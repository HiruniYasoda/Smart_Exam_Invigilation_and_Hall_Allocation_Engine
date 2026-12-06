const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const dotenv = require('dotenv');
const routes = require('./routes/index');
const { errorHandler } = require('./middlewares/errorHandler');
const { requestLogger } = require('./middlewares/logger');

dotenv.config();

const validateEnv = require('./config/env');
const config = validateEnv();

const app = express();

// CORS configuration for Vite frontend and configured client origins
const allowedOrigins = new Set(
  [config.FRONTEND_URL, ...(config.CORS_ORIGINS ? config.CORS_ORIGINS.split(',') : [])]
    .map(origin => origin.trim())
    .filter(Boolean)
);

// Check whether an incoming request origin is permitted by CORS policy
function checkCorsOrigin(origin, callback) {
  if (!origin || allowedOrigins.has(origin)) {
    return callback(null, true);
  }
  return callback(new Error('Not allowed by CORS'));
}

app.use(cors({
  origin: checkCorsOrigin,
  credentials: true
}));

// Body parsing and request logging middlewares
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
if (config.NODE_ENV !== 'test') {
  app.use(requestLogger);
}

// API Routes
app.use('/api', routes);

// 404 handler for undefined API routes
app.use((req, res) => {
  res.status(404).json({ success: false, message: 'Resource not found' });
});

// Centralized error handler
app.use(errorHandler);

const PORT = config.PORT || 3000;

// Connect to MongoDB before starting the HTTP server
async function startServer() {
  try {
    await mongoose.connect(config.MONGO_URI);
    console.log('MongoDB connected successfully');
    app.listen(PORT, () => {
      console.log(`Server is running on port ${PORT}`);
    });
  } catch (err) {
    console.error('MongoDB connection error:', err.message);
    process.exit(1);
  }
}

if (require.main === module && config.NODE_ENV !== 'test') {
  startServer();
}

module.exports = app;
