const mongoose = require('mongoose');

// Execute a database work callback inside a MongoDB transaction when supported, falling back cleanly otherwise
async function withTransaction(workFn) {
  if (mongoose.connection.readyState !== 1 || typeof mongoose.startSession !== 'function') {
    return await workFn(null);
  }

  const session = await mongoose.startSession();
  try {
    let result;
    await session.withTransaction(async () => {
      result = await workFn(session);
    });
    return result;
  } catch (err) {
    // Gracefully fall back if MongoDB is running as a standalone instance without replica set support
    if (err && /replica set|Transaction numbers are only allowed/i.test(err.message)) {
      return await workFn(null);
    }
    throw err;
  } finally {
    await session.endSession();
  }
}

module.exports = { withTransaction };