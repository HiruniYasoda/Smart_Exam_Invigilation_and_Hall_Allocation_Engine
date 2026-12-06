// Centralized Express error-handling middleware
exports.errorHandler = (err, req, res, next) => {
  console.error(err.stack || err.message);
  const statusCode = err.message === 'Not allowed by CORS' ? 403 : (err.statusCode || 500);
  const isProd = process.env.NODE_ENV === 'production';

  res.status(statusCode).json({
    success: false,
    message: isProd && statusCode === 500 ? 'Internal server error' : (err.message || 'Server Error')
  });
};