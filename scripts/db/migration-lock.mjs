export async function withMigrationLock(sql, apply) {
  const connection = await sql.reserve();
  let acquired = false;
  try {
    const [lock] = await connection`SELECT pg_try_advisory_lock(719401, 1) AS acquired`;
    acquired = lock.acquired;
    if (!acquired) throw new Error('Another migration application is running.');
    return await apply();
  } finally {
    try {
      if (acquired) await connection`SELECT pg_advisory_unlock(719401, 1)`;
    } finally {
      connection.release();
    }
  }
}
