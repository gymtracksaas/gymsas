export async function withMigrationLock(sql, apply) {
  const connection = await sql.reserve();
  let acquired = false;
  try {
    const [lock] = await connection`SELECT pg_try_advisory_lock(719401, 1) AS acquired`;
    acquired = lock.acquired;
    if (!acquired) throw new Error('Another migration application is running.');
    // The work runs on the reserved connection, so its statements join the
    // session that holds the lock.
    return await apply(connection);
  } finally {
    try {
      if (acquired) await connection`SELECT pg_advisory_unlock(719401, 1)`;
    } finally {
      connection.release();
    }
  }
}
