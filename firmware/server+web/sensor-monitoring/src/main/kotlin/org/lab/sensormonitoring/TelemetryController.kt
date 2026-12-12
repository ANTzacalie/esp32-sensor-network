package org.lab.sensormonitoring

import org.springframework.beans.factory.annotation.Value
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.transaction.annotation.Transactional
import org.springframework.web.bind.annotation.*
import org.springframework.web.server.ResponseStatusException
import tools.jackson.databind.JsonNode
import java.sql.Types
import java.time.DateTimeException
import java.time.Instant
import java.time.LocalDate
import java.time.LocalDateTime
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

data class TelemetrySample(val temperature: Double?, val pressure: Double?, val humidity: Double? = null, val movement: Int? = null, val light: Double?, val latitude: Double? = null, val longitude: Double? = null)

/** Stores indoor and outdoor samples without inventing readings for unfitted sensors. */
@RestController
@RequestMapping("/api")
class TelemetryController(
    private val jdbc: JdbcTemplate,
    @Value("\${sensor.api-key:}") private val sensorApiKey: String,
    @Value("\${sensor.ingest.auth:shared-key}") authMode: String
) {
    private val byDeviceId = authMode == "device-id"
    private val deviceIdPattern = Regex("[a-f0-9]{32}")

    /** Accept a JSON table, validate every row, then store the whole batch as one transaction. */
    @Transactional
    @PostMapping("/ingest/matrix")
    fun ingestMatrix(
        @RequestHeader("X-Sensor-Key", required = false) key: String?,
        @RequestHeader("X-Sensor-ID", required = false) sensorId: String?,
        @RequestBody body: JsonNode
    ): Map<String, Any> {
        requireSensorKey(key)
        val (headerNode, rowNodes) = extractTable(body)
        // Normalize headings so names like "GPS Latitude" and "gps_latitude" map to the same field.
        val columns = headerNode.mapIndexed { index, node -> normalizeHeader(node.asString("")) to index }.toMap()
        val bankColumn = column(columns, "bank", "sensorbank", "bankid")
        val moduleColumn = column(columns, "sensornumber", "modulenumber", "number", "module", "modulenumberid")
            ?: if (byDeviceId) null else column(columns, "sensorid")
        val sensorIdColumn = column(columns, "sensoruuid", "deviceuuid", "sensorcode", "sensorid", "uuid")
        val timestampColumn = column(columns, "timestamp", "datetime", "sensordatetime", "timeanddateonsensor", "recordedat")
        val dateColumn = column(columns, "date", "sensor date", "dateonsensor")
        val timeColumn = column(columns, "time", "sensortime", "timeonsensor")
        val temperatureColumn = column(columns, "temperature", "temp", "temperaturec", "tempc")
        val pressureColumn = column(columns, "pressure", "pressurehpa", "barometricpressure")
        val humidityColumn = column(columns, "humidity", "humiditypercent", "humiditypct", "humidityrh")
        val movementColumn = column(columns, "movement", "motion", "movementevents", "motionevents")
        val lightColumn = column(columns, "light", "lightlux", "illuminance", "lux")
        val latitudeColumn = column(columns, "latitude", "lat", "gpslatitude", "locationlatitude")
        val longitudeColumn = column(columns, "longitude", "lon", "lng", "gpslongitude", "locationlongitude")
        val required = listOf(bankColumn, moduleColumn, temperatureColumn, pressureColumn, lightColumn)
        if (required.any { it == null } || (timestampColumn == null && dateColumn == null)) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Table needs sensor bank, sensor number, date/time, temperature, pressure, and light columns")
        }
        if (rowNodes.isEmpty() || rowNodes.size > 5000) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "A matrix must contain between 1 and 5000 data rows")
        }

        data class ParsedRow(val moduleId: Int, val timestamp: String, val reading: TelemetrySample, val latitude: Double?, val longitude: Double?)
        // Validate the entire batch before writing any rows so a bad cell cannot leave partial data.
        val parsed = rowNodes.mapIndexed { rowIndex, row ->
            if (!row.isArray || row.size() < headerNode.size) {
                throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Row ${rowIndex + 1} does not have enough cells for the header")
            }
            fun cell(index: Int?): String? = index?.let { row.get(it) }?.takeUnless { it.isNull }?.let {
                if (it.isContainer) throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Expected a scalar value in row ${rowIndex + 1}")
                it.asString().trim().takeIf(String::isNotEmpty)
            }
            val bankId = cell(bankColumn)?.toIntOrNull() ?: throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid sensor bank in row ${rowIndex + 1}")
            val moduleNumber = cell(moduleColumn)?.toIntOrNull() ?: throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid sensor number in row ${rowIndex + 1}")
            val identity = if (byDeviceId) deviceIdentity(cell(sensorIdColumn), sensorId) else null
            val timestampText = if (timestampColumn != null) cell(timestampColumn) else listOfNotNull(cell(dateColumn), cell(timeColumn)).joinToString(" ").takeIf { it.isNotBlank() }
            val timestamp = parseSensorTimestamp(timestampText ?: throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Missing date/time in row ${rowIndex + 1}"), rowIndex)
            val reading = TelemetrySample(
                temperature = cell(temperatureColumn)?.toDoubleOrNull() ?: invalidCell(rowIndex, "temperature"),
                pressure = cell(pressureColumn)?.toDoubleOrNull() ?: invalidCell(rowIndex, "pressure"),
                humidity = cell(humidityColumn)?.let { it.toDoubleOrNull() ?: invalidCell(rowIndex, "humidity") },
                movement = cell(movementColumn)?.let(::parseMovement),
                light = cell(lightColumn)?.toDoubleOrNull() ?: invalidCell(rowIndex, "light")
            )
            validateReading(reading, rowIndex)
            val latitude = cell(latitudeColumn)?.let { it.toDoubleOrNull() ?: invalidCell(rowIndex, "latitude") }
            val longitude = cell(longitudeColumn)?.let { it.toDoubleOrNull() ?: invalidCell(rowIndex, "longitude") }
            validateCoordinates(latitude, longitude, rowIndex)
            val moduleId = resolveModule(bankId, moduleNumber, identity)
            ParsedRow(moduleId, timestamp, reading, latitude, longitude)
        }

        jdbc.batchUpdate("INSERT INTO sensor_reading(module_id, recorded_at, temperature, pressure, humidity, movement, light) VALUES (?, ?, ?, ?, ?, ?, ?)", parsed, 250) { statement, row ->
            statement.setInt(1, row.moduleId)
            statement.setString(2, row.timestamp)
            statement.setObject(3, row.reading.temperature, Types.DOUBLE)
            statement.setObject(4, row.reading.pressure, Types.DOUBLE)
            statement.setObject(5, row.reading.humidity, Types.DOUBLE)
            statement.setObject(6, row.reading.movement, Types.INTEGER)
            statement.setObject(7, row.reading.light, Types.DOUBLE)
        }
        parsed.groupBy { it.moduleId }.forEach { (moduleId, rows) ->
            val location = rows.lastOrNull { it.latitude != null }
            if (location != null) jdbc.update("UPDATE sensor_module SET status='online', latitude=?, longitude=? WHERE id=?", location.latitude, location.longitude, moduleId)
            else jdbc.update("UPDATE sensor_module SET status='online' WHERE id=?", moduleId)
        }
        return mapOf("status" to "accepted", "rowsAccepted" to parsed.size)
    }

    /** Accept one reading directly from a module; optional GPS values update its saved map pin. */
    @Transactional
    @PostMapping("/ingest/{bankId}/{moduleNumber}")
    fun ingest(
        @PathVariable bankId: Int,
        @PathVariable moduleNumber: Int,
        @RequestHeader("X-Sensor-Key", required = false) key: String?,
        @RequestHeader("X-Sensor-ID", required = false) sensorId: String?,
        @RequestBody reading: TelemetrySample
    ): Map<String, Any> {
        requireSensorKey(key)
        validateReading(reading)
        validateCoordinates(reading.latitude, reading.longitude)
        val identity = if (byDeviceId) deviceIdentity(sensorId, null) else null
        val moduleId = resolveModule(bankId, moduleNumber, identity)
        val timestamp = LocalDateTime.now().format(DateTimeFormatter.ISO_LOCAL_DATE_TIME)
        jdbc.update("INSERT INTO sensor_reading(module_id, recorded_at, temperature, pressure, humidity, movement, light) VALUES (?, ?, ?, ?, ?, ?, ?)", moduleId, timestamp, reading.temperature, reading.pressure, reading.humidity, reading.movement, reading.light)
        if (reading.latitude != null) jdbc.update("UPDATE sensor_module SET status='online', latitude=?, longitude=? WHERE id=?", reading.latitude, reading.longitude, moduleId)
        else jdbc.update("UPDATE sensor_module SET status='online' WHERE id=?", moduleId)
        return mapOf("status" to "accepted", "bankId" to bankId, "moduleNumber" to moduleNumber, "recordedAt" to timestamp)
    }

    private fun requireSensorKey(key: String?) {
        if (!byDeviceId && (sensorApiKey.isBlank() || key != sensorApiKey)) {
            throw ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid sensor API key")
        }
    }

    private fun deviceIdentity(value: String?, header: String?): String {
        val id = value?.lowercase()
        if (id == null || !deviceIdPattern.matches(id) || (header != null && header.lowercase() != id)) {
            throw ResponseStatusException(HttpStatus.UNAUTHORIZED, "Invalid sensor ID")
        }
        return id
    }

    private fun resolveModule(bank: Int, number: Int, sensorId: String?): Int {
        val sql = "SELECT id FROM sensor_module WHERE bank_id=? AND module_number=?"
        val mapper = org.springframework.jdbc.core.RowMapper { rs, _ -> rs.getInt(1) }
        val matches = if (sensorId == null) jdbc.query(sql, mapper, bank, number)
        else jdbc.query("$sql AND sensor_uuid=? AND active=1", mapper, bank, number, sensorId)
        return matches.firstOrNull()
            ?: throw ResponseStatusException(HttpStatus.NOT_FOUND, "Sensor module $number was not found in bank $bank")
    }

    private fun validateReading(reading: TelemetrySample, rowIndex: Int? = null) {
        val (temperature, pressure, humidity, movement, light) = reading
        if (temperature == null || temperature !in -80.0..100.0 ||
            pressure == null || pressure !in 100.0..1200.0 ||
            (humidity != null && humidity !in 0.0..100.0) ||
            (movement != null && movement < 0) || light == null || !light.isFinite() || light < 0.0
        ) {
            val rowText = rowIndex?.let { " in row ${it + 1}" } ?: ""
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Reading values are outside supported ranges$rowText")
        }
    }

    /** Require GPS coordinates as a pair and check they are valid latitude/longitude values. */
    private fun validateCoordinates(latitude: Double?, longitude: Double?, rowIndex: Int? = null) {
        val rowText = rowIndex?.let { " in row ${it + 1}" } ?: ""
        if ((latitude == null) != (longitude == null)) throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Latitude and longitude must be provided together$rowText")
        if ((latitude != null && latitude !in -90.0..90.0) || (longitude != null && longitude !in -180.0..180.0)) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Coordinates are outside valid ranges$rowText")
        }
    }

    private fun parseMovement(value: String): Int = when (value.lowercase()) {
        "true", "yes", "on" -> 1
        "false", "no", "off" -> 0
        else -> value.toIntOrNull() ?: throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Movement must be a non-negative number or boolean")
    }

    /** Normalize common device timestamp formats to an ISO local date/time string for SQLite. */
    private fun parseSensorTimestamp(value: String, rowIndex: Int): String {
        val timestamp = try {
            runCatching { OffsetDateTime.parse(value).atZoneSameInstant(ZoneId.systemDefault()).toLocalDateTime() }.getOrNull()
                ?: runCatching { LocalDateTime.parse(value, DateTimeFormatter.ISO_LOCAL_DATE_TIME) }.getOrNull()
                ?: runCatching { LocalDateTime.parse(value, DateTimeFormatter.ofPattern("yyyy-MM-dd HH:mm:ss")) }.getOrNull()
                ?: runCatching { LocalDateTime.parse(value, DateTimeFormatter.ofPattern("dd/MM/yyyy HH:mm:ss")) }.getOrNull()
                ?: runCatching { LocalDate.parse(value, DateTimeFormatter.ISO_DATE).atStartOfDay() }.getOrNull()
                ?: run {
                    val epoch = value.toLongOrNull() ?: throw DateTimeException("Unsupported timestamp")
                    val instant = if (value.trimStart('-').length >= 13) Instant.ofEpochMilli(epoch) else Instant.ofEpochSecond(epoch)
                    LocalDateTime.ofInstant(instant, ZoneId.systemDefault())
                }
        } catch (_: DateTimeException) {
            throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Invalid sensor date/time in row ${rowIndex + 1}: $value")
        }
        return timestamp.format(DateTimeFormatter.ISO_LOCAL_DATE_TIME)
    }

    /** Read either a raw matrix, a matrix property, or a separate headers/rows envelope. */
    private fun extractTable(body: JsonNode): Pair<List<JsonNode>, List<JsonNode>> {
        if (body.isArray) {
            if (body.size() < 2 || !body[0].isArray) throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Send a matrix with a header row and at least one data row")
            return body[0].toList() to body.drop(1)
        }
        if (body.isObject) {
            val matrix = body.get("matrix")
            if (matrix?.isArray == true && matrix.size() >= 2 && matrix[0].isArray) return matrix[0].toList() to matrix.drop(1)
            val headers = body.get("headers")
            val rows = body.get("rows")
            if (headers?.isArray == true && rows?.isArray == true) return headers.toList() to rows.toList()
        }
        throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Expected a JSON matrix or an object containing headers and rows")
    }

    private fun normalizeHeader(value: String): String = value.lowercase().filter { it.isLetterOrDigit() }

    private fun column(columns: Map<String, Int>, vararg aliases: String): Int? = aliases.firstNotNullOfOrNull { alias -> columns[normalizeHeader(alias)] }

    private fun invalidCell(rowIndex: Int, name: String): Nothing = throw ResponseStatusException(HttpStatus.BAD_REQUEST, "Missing or invalid $name in row ${rowIndex + 1}")
}
