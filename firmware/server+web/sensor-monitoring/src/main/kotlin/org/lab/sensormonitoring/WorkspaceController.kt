package org.lab.sensormonitoring

import jakarta.servlet.http.HttpServletRequest
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.web.bind.annotation.*
import org.springframework.web.server.ResponseStatusException
import java.time.LocalDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter

data class ServerLocation(val latitude: Double?, val longitude: Double?, val timeZone: String)
data class WorkspaceConfig(val settings: ServerLocation, val clockZone: String)
data class CommentInput(val text: String)
data class WorkspaceComment(val author: String, val text: String, val timestamp: String)

/** Date comune ale spațiului de lucru, disponibile și în pachetul HTTPS. */
@RestController
@RequestMapping("/api/workspace")
class WorkspaceController(private val jdbc: JdbcTemplate) {

    internal fun user(request: HttpServletRequest, admin: Boolean = false): String {
        val session = request.getSession(false) ?: fail(HttpStatus.UNAUTHORIZED)
        val email = session.getAttribute("userEmail") as? String ?: fail(HttpStatus.UNAUTHORIZED)
        val role = session.getAttribute("role") as? String
        // Pachetul HTTPS permite deconectarea imediată și blocarea conturilor.
        if (role != null) {
            val currentRole = jdbc.query(
                """SELECT u.role FROM app_user u JOIN active_session s ON s.email=u.email
                   WHERE u.email=? AND s.session_id=? AND u.active=1
                   AND (u.banned_until IS NULL OR u.banned_until<=?)""",
                { rs, _ -> rs.getString(1) }, email, session.id, LocalDateTime.now().toString()
            ).firstOrNull() ?: fail(HttpStatus.UNAUTHORIZED)
            if (admin && currentRole != "admin") fail(HttpStatus.FORBIDDEN)
        } else if (admin || jdbc.queryForObject(
                "SELECT COUNT(*) FROM app_user WHERE email=?", Int::class.java, email
            ) != 1
        ) {
            fail(if (admin) HttpStatus.FORBIDDEN else HttpStatus.UNAUTHORIZED)
        }
        return email
    }

    private fun fail(status: HttpStatus, message: String = status.reasonPhrase): Nothing =
        throw ResponseStatusException(status, message)

    @GetMapping("/settings")
    fun settings(request: HttpServletRequest): WorkspaceConfig {
        user(request)
        return WorkspaceConfig(readLocation(), ZoneId.systemDefault().id)
    }

    private fun readLocation(): ServerLocation = jdbc.query(
        "SELECT latitude, longitude, time_zone FROM workspace_settings WHERE id=1"
    ) { rs, _ ->
        ServerLocation(rs.getObject(1)?.let { rs.getDouble(1) },
            rs.getObject(2)?.let { rs.getDouble(2) }, rs.getString(3))
    }.firstOrNull() ?: ServerLocation(null, null, ZoneId.systemDefault().id)

    @PostMapping("/settings")
    fun updateSettings(request: HttpServletRequest, @RequestBody settings: ServerLocation): ServerLocation {
        user(request, admin = true)
        val (latitude, longitude, timeZone) = settings
        if ((latitude == null) != (longitude == null) ||
            (latitude != null && (latitude !in -90.0..90.0 || longitude!! !in -180.0..180.0)) ||
            timeZone !in ZoneId.getAvailableZoneIds()
        ) fail(HttpStatus.BAD_REQUEST, "Invalid coordinates or time zone")
        jdbc.update(
            """INSERT INTO workspace_settings(id, latitude, longitude, time_zone) VALUES(1,?,?,?)
               ON CONFLICT(id) DO UPDATE SET latitude=excluded.latitude, longitude=excluded.longitude,
               time_zone=excluded.time_zone""", latitude, longitude, timeZone
        )
        return settings
    }

    private fun checkTarget(kind: String, id: Int) {
        val table = when (kind) {
            "banks" -> "sensor_bank"
            "modules" -> "sensor_module"
            else -> fail(HttpStatus.NOT_FOUND)
        }
        if (jdbc.queryForObject("SELECT COUNT(*) FROM $table WHERE id=?", Int::class.java, id) != 1)
            fail(HttpStatus.NOT_FOUND)
    }

    @GetMapping("/{kind}/{id}/comments")
    fun comments(request: HttpServletRequest, @PathVariable kind: String, @PathVariable id: Int): List<WorkspaceComment> {
        user(request)
        checkTarget(kind, id)
        return jdbc.query(
            """SELECT author, comment, created_at FROM workspace_comment
               WHERE kind=? AND target_id=? ORDER BY id DESC LIMIT 100""",
            { rs, _ -> WorkspaceComment(rs.getString(1), rs.getString(2), rs.getString(3)) }, kind, id
        )
    }

    @PostMapping("/{kind}/{id}/comments")
    @ResponseStatus(HttpStatus.CREATED)
    fun addComment(
        request: HttpServletRequest, @PathVariable kind: String, @PathVariable id: Int,
        @RequestBody input: CommentInput
    ): WorkspaceComment {
        val author = user(request)
        checkTarget(kind, id)
        val comment = input.text.trim()
        if (comment.isEmpty() || comment.length > 2000)
            fail(HttpStatus.BAD_REQUEST, "Comments must contain 1 to 2000 characters")
        val created = java.time.Instant.now().toString()
        jdbc.update(
            "INSERT INTO workspace_comment(kind, target_id, author, comment, created_at) VALUES(?,?,?,?,?)",
            kind, id, author, comment, created
        )
        return WorkspaceComment(author, comment, created)
    }

    @GetMapping("/{kind}/{id}/history")
    fun history(
        request: HttpServletRequest, @PathVariable kind: String, @PathVariable id: Int,
        @RequestParam(defaultValue = "24") hours: Int
    ): Map<Int, List<TelemetryReading>> {
        user(request)
        checkTarget(kind, id)
        val now = LocalDateTime.now()
        val clockZone = ZoneId.systemDefault()
        val interval = if (kind == "banks") 24 else hours.coerceIn(1, 720)
        val selector = if (kind == "banks") "m.bank_id=?" else "m.id=?"
        // Schema veche nu are coloana active. Buildul HTTPS o adaugă la pornire.
        val active = if (kind == "banks" && jdbc.queryForList("PRAGMA table_info(sensor_module)")
                .any { it["name"] == "active" }
        ) "AND m.active=1 AND b.active=1" else ""
        return jdbc.query(
            """SELECT m.id, r.recorded_at, r.temperature, r.pressure, r.humidity, r.movement, r.light
               FROM sensor_module m JOIN sensor_bank b ON b.id=m.bank_id
               JOIN sensor_reading r ON r.module_id=m.id
               WHERE $selector $active AND r.recorded_at BETWEEN ? AND ?
               ORDER BY m.id, r.recorded_at, r.id""",
            { rs, _ -> rs.getInt(1) to rs.telemetryReading(
                LocalDateTime.parse(rs.getString("recorded_at")).atZone(clockZone).toOffsetDateTime().toString()
            ) },
            id, now.minusHours(interval.toLong()).format(DateTimeFormatter.ISO_LOCAL_DATE_TIME),
            now.format(DateTimeFormatter.ISO_LOCAL_DATE_TIME)
        ).groupBy({ it.first }, { it.second })
    }
}
