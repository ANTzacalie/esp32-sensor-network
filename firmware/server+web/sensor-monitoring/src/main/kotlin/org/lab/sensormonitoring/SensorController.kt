package org.lab.sensormonitoring

import jakarta.servlet.http.HttpSession
import org.springframework.http.HttpStatus
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.web.bind.annotation.*
import org.springframework.web.server.ResponseStatusException
import org.springframework.security.crypto.bcrypt.BCryptPasswordEncoder
import java.time.LocalDateTime
import java.time.format.DateTimeFormatter

data class Credentials(val email: String, val password: String)
data class BankDto(val id: Int, val name: String, val modules: Int, val online: Int)
data class ModuleDto(val id: Int, val bankId: Int, val number: Int, val name: String, val status: String, val recordedAt: String?, val temperature: Double?, val pressure: Double?, val humidity: Double?, val movement: Int?, val light: Double?, val latitude: Double?, val longitude: Double?)
/** HTTP endpoints for user sessions, sensor dashboards. */
@RestController
@RequestMapping("/api")
class SensorController(private val jdbc: JdbcTemplate) {
    private val passwordEncoder = BCryptPasswordEncoder()

    /** Checks the demo/user account and starts a browser session. */
    @PostMapping("/login")
    fun login(@RequestBody credentials: Credentials, session: HttpSession): Map<String, Any> {
        val email = credentials.email.trim().lowercase()
        val hash = jdbc.query("SELECT password_hash FROM app_user WHERE email = ?", { rs, _ -> rs.getString(1) }, email).firstOrNull()
        if (hash == null || !passwordEncoder.matches(credentials.password, hash)) {
            throw ResponseStatusException(HttpStatus.UNAUTHORIZED, "Email or password is incorrect")
        }
        session.setAttribute("userEmail", email)
        return mapOf("email" to email)
    }

    @PostMapping("/logout")
    fun logout(session: HttpSession): Map<String, String> { session.invalidate(); return mapOf("status" to "ok") }

    @GetMapping("/session")
    fun session(session: HttpSession): Map<String, Any?> = mapOf("authenticated" to (session.getAttribute("userEmail") != null), "email" to session.getAttribute("userEmail"))

    /** Return the banks and online module counts shown in the sidebar. */
    @GetMapping("/banks")
    fun banks(session: HttpSession): List<BankDto> {
        requireLogin(session)
        return jdbc.query("SELECT b.id, b.name, COUNT(m.id) modules, SUM(CASE WHEN m.status='online' THEN 1 ELSE 0 END) online FROM sensor_bank b LEFT JOIN sensor_module m ON m.bank_id=b.id GROUP BY b.id ORDER BY b.id") { rs, _ ->
            BankDto(rs.getInt("id"), rs.getString("name"), rs.getInt("modules"), rs.getInt("online"))
        }
    }

    /** Return one bank's 25 modules together with their latest reading and GPS position. */
    @GetMapping("/banks/{bankId}/modules")
    fun modules(@PathVariable bankId: Int, session: HttpSession): List<ModuleDto> {
        requireLogin(session)
        return jdbc.query("""SELECT m.id, m.bank_id, m.module_number, m.name, m.status, m.latitude, m.longitude, r.recorded_at, r.temperature, r.pressure, r.humidity, r.movement, r.light
            FROM sensor_module m LEFT JOIN sensor_reading r ON r.id=(SELECT r2.id FROM sensor_reading r2 WHERE r2.module_id=m.id ORDER BY r2.recorded_at DESC, r2.id DESC LIMIT 1)
            WHERE m.bank_id=? ORDER BY m.module_number""", { rs, _ ->
            ModuleDto(rs.getInt("id"), rs.getInt("bank_id"), rs.getInt("module_number"), rs.getString("name"), rs.getString("status"), rs.getString("recorded_at"), rs.getObject("temperature")?.let { rs.getDouble("temperature") }, rs.getObject("pressure")?.let { rs.getDouble("pressure") }, rs.getObject("humidity")?.let { rs.getDouble("humidity") }, rs.getObject("movement")?.let { rs.getInt("movement") }, rs.getObject("light")?.let { rs.getDouble("light") }, rs.getObject("latitude")?.let { rs.getDouble("latitude") }, rs.getObject("longitude")?.let { rs.getDouble("longitude") })
        }, bankId)
    }

    /** Return recent history points for the selected module's chart. */
    @GetMapping("/modules/{moduleId}/history")
    fun history(@PathVariable moduleId: Int, @RequestParam(defaultValue = "24") hours: Int, session: HttpSession): List<TelemetryReading> {
        requireLogin(session)
        val now = LocalDateTime.now()
        val since = now.minusHours(hours.coerceIn(1, 720).toLong())
        return jdbc.query("""SELECT recorded_at, temperature, pressure, humidity, movement, light FROM sensor_reading
            WHERE module_id=? AND recorded_at BETWEEN ? AND ? ORDER BY recorded_at, id""", { rs, _ ->
            rs.telemetryReading()
        }, moduleId, since.format(DateTimeFormatter.ISO_LOCAL_DATE_TIME), now.format(DateTimeFormatter.ISO_LOCAL_DATE_TIME))
    }

    private fun requireLogin(session: HttpSession) {
        if (session.getAttribute("userEmail") == null) throw ResponseStatusException(HttpStatus.UNAUTHORIZED, "Please sign in")
    }

}
