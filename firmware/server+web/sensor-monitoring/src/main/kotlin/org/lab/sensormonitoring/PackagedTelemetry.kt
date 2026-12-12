package org.lab.sensormonitoring

import jakarta.servlet.http.HttpServletRequest
import org.springframework.boot.autoconfigure.condition.ConditionalOnProperty
import org.springframework.boot.webmvc.autoconfigure.WebMvcRegistrations
import org.springframework.context.annotation.Configuration
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.web.bind.annotation.GetMapping
import org.springframework.web.bind.annotation.PathVariable
import org.springframework.web.bind.annotation.RequestParam
import org.springframework.web.bind.annotation.RestController
import org.springframework.web.servlet.mvc.method.RequestMappingInfo
import org.springframework.web.servlet.mvc.method.annotation.RequestMappingHandlerMapping
import java.lang.reflect.Method

/** Retires the three former mappings when updating the existing desktop distribution. */
@Configuration
@ConditionalOnProperty(name = ["sensor.ingest.auth"], havingValue = "device-id")
class PackagedTelemetry : WebMvcRegistrations {
    override fun getRequestMappingHandlerMapping(): RequestMappingHandlerMapping =
        object : RequestMappingHandlerMapping() {
            override fun getMappingForMethod(method: Method, handlerType: Class<*>): RequestMappingInfo? {
                if (handlerType == SensorController::class.java &&
                    method.name in setOf("ingest", "ingestMatrix", "history")
                ) return null
                return super.getMappingForMethod(method, handlerType)
            }
        }
}

@RestController
@ConditionalOnProperty(name = ["sensor.ingest.auth"], havingValue = "device-id")
class PackagedTelemetryHistory(private val jdbc: JdbcTemplate, private val workspace: WorkspaceController) {
    @GetMapping("/api/modules/{moduleId}/history")
    fun history(
        @PathVariable moduleId: Int, @RequestParam(defaultValue = "24") hours: Int,
        request: HttpServletRequest
    ): List<TelemetryReading> {
        workspace.user(request)
        return jdbc.query(
            """SELECT recorded_at, temperature, pressure, humidity, movement, light
               FROM sensor_reading WHERE module_id=? ORDER BY recorded_at DESC, id DESC LIMIT ?""",
            { rs, _ -> rs.telemetryReading() }, moduleId, hours.coerceIn(1, 168)
        ).asReversed()
    }
}
