// Recursively remove MongoDB query operators ($-keys and dotted keys) from objects
function stripMongoOperators(value) {
  if (Array.isArray(value)) {
    return value.map(stripMongoOperators);
  }
  if (value && typeof value === 'object') {
    const clean = {};
    for (const [key, nested] of Object.entries(value)) {
      if (key.startsWith('$') || key.includes('.')) {
        continue;
      }
      clean[key] = stripMongoOperators(nested);
    }
    return clean;
  }
  return value;
}

// Sanitize incoming request body and query objects against NoSQL operator injection
exports.sanitizeRequestInputs = (req, res, next) => {
  if (req.body && typeof req.body === 'object') {
    req.body = stripMongoOperators(req.body);
  }
  if (req.query && typeof req.query === 'object') {
    req.query = stripMongoOperators(req.query);
  }
  next();
};

// Apply standard HTTP security headers onto every API response
exports.securityHeaders = (req, res, next) => {
  res.removeHeader('X-Powered-By');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'no-referrer');
  next();
};

// Create an in-memory fixed-window rate limiter middleware per client IP
exports.createRateLimiter = ({
  windowMs = 15 * 60 * 1000,
  max = 60,
  message = 'Too many requests, please try again later.',
  enforceInTest = false
} = {}) => {
  const hits = new Map();

  return (req, res, next) => {
    if (process.env.NODE_ENV === 'test' && !enforceInTest) {
      return next();
    }

    const clientIp = req.ip || req.headers?.['x-forwarded-for'] || 'unknown';
    const now = Date.now();
    const record = hits.get(clientIp);

    if (!record || now > record.resetAt) {
      hits.set(clientIp, { count: 1, resetAt: now + windowMs });
      return next();
    }

    record.count += 1;
    if (record.count > max) {
      return res.status(429).json({ success: false, message });
    }

    next();
  };
};