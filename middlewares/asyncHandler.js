// Wrap async Express route handlers so rejected promises reach errorHandler cleanly
exports.asyncHandler = (fn) => {
  return (req, res, next) => {
    Promise.resolve(fn(req, res, next)).catch(next);
  };
};