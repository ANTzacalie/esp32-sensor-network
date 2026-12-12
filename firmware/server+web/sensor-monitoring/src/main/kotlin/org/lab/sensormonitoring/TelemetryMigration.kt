package org.lab.sensormonitoring

import org.springframework.boot.ApplicationArguments
import org.springframework.boot.ApplicationRunner
import org.springframework.core.Ordered
import org.springframework.core.annotation.Order
import org.springframework.jdbc.core.JdbcTemplate
import org.springframework.stereotype.Component
import org.springframework.transaction.support.TransactionTemplate
import org.springframework.transaction.PlatformTransactionManager

@Component
@Order(Ordered.HIGHEST_PRECEDENCE)
class TelemetryMigration(
    private val jdbc: JdbcTemplate,
    private val transactionManager: PlatformTransactionManager
) : ApplicationRunner {
    override fun run(args: ApplicationArguments) {
        TransactionTemplate(transactionManager).executeWithoutResult {
            val constrained = jdbc.query("PRAGMA table_info(sensor_reading)") { rs, _ ->
                rs.getString("name") in setOf("humidity", "movement") && rs.getInt("notnull") != 0
            }.any { it }
            if (!constrained) return@executeWithoutResult

            // SQLite cannot drop a NOT NULL constraint in place. Copy the original sample IDs as well.
            jdbc.execute(
                """CREATE TABLE sensor_reading_nullable(
                   id INTEGER PRIMARY KEY AUTOINCREMENT,
                   module_id INTEGER NOT NULL REFERENCES sensor_module(id),
                   recorded_at TEXT NOT NULL,
                   temperature REAL NOT NULL,
                   pressure REAL NOT NULL,
                   humidity REAL,
                   movement INTEGER,
                   light REAL NOT NULL
                )"""
            )
            val columns = "id, module_id, recorded_at, temperature, pressure, humidity, movement, light"
            jdbc.execute("INSERT INTO sensor_reading_nullable($columns) SELECT $columns FROM sensor_reading")
            jdbc.execute("DROP TABLE sensor_reading")
            jdbc.execute("ALTER TABLE sensor_reading_nullable RENAME TO sensor_reading")
            jdbc.execute("CREATE INDEX idx_readings_module_time ON sensor_reading(module_id, recorded_at)")
        }
    }
}
