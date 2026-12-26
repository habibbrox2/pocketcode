package app.pocketharness.claude.local

import android.content.Context
import androidx.room.Dao
import androidx.room.Database
import androidx.room.Entity
import androidx.room.Insert
import androidx.room.OnConflictStrategy
import androidx.room.Query
import androidx.room.Room
import androidx.room.RoomDatabase

@Entity(tableName = "records", primaryKeys = ["kind", "id"])
data class RecordEntity(
    val kind: String,
    val id: String,
    val json: String,
    val updatedAt: Long = System.currentTimeMillis(),
)

@Dao
interface RecordDao {
    @Query("SELECT * FROM records WHERE kind = :kind ORDER BY updatedAt ASC")
    suspend fun list(kind: String): List<RecordEntity>

    @Query("SELECT * FROM records WHERE kind = :kind AND id = :id LIMIT 1")
    suspend fun get(kind: String, id: String): RecordEntity?

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun upsert(record: RecordEntity)

    @Query("DELETE FROM records WHERE kind = :kind AND id = :id")
    suspend fun delete(kind: String, id: String)

    @Query("DELETE FROM records WHERE kind = :kind")
    suspend fun clear(kind: String)

    @Query("DELETE FROM records WHERE kind IN ('session', 'run', 'message', 'toolAction')")
    suspend fun clearSessions()

    @Query("SELECT * FROM records")
    suspend fun all(): List<RecordEntity>

    @Query("DELETE FROM records")
    suspend fun clearAll()

    @Insert(onConflict = OnConflictStrategy.REPLACE)
    suspend fun insertAll(records: List<RecordEntity>)
}

@Database(entities = [RecordEntity::class], version = 1, exportSchema = false)
abstract class LocalDatabase : RoomDatabase() {
    abstract fun records(): RecordDao

    companion object {
        @Volatile
        private var instance: LocalDatabase? = null

        fun get(context: Context): LocalDatabase =
            instance ?: synchronized(this) {
                instance ?: Room.databaseBuilder(
                    context.applicationContext,
                    LocalDatabase::class.java,
                    "pocketcode-local.db",
                ).fallbackToDestructiveMigration().build().also { instance = it }
            }
    }
}
