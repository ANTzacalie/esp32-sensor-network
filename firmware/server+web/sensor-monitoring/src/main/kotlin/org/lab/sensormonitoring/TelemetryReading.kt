package org.lab.sensormonitoring

import java.sql.ResultSet

data class TelemetryReading(
    val recordedAt: String,
    val temperature: Double,
    val pressure: Double,
    val humidity: Double?,
    val movement: Int?,
    val light: Double
)

/** SQLite's numeric getters return zero for SQL NULL, so check the optional columns first. */
internal fun ResultSet.telemetryReading(recordedAt: String = getString("recorded_at")) = TelemetryReading(
    recordedAt, getDouble("temperature"), getDouble("pressure"),
    (getObject("humidity") as? Number)?.toDouble(),
    (getObject("movement") as? Number)?.toInt(), getDouble("light")
)
