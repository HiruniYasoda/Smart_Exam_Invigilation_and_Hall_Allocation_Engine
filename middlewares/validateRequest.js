const mongoose = require('mongoose');
const { validateExamSlot } = require('../utils/timeUtils');

// Verify that all specified fields are present and non-empty in req.body
exports.validateFields = (fields = []) => {
  return (req, res, next) => {
    const missing = fields.filter(field => {
      const value = req.body?.[field];
      return value === undefined || value === null || value === '';
    });
    if (missing.length > 0) {
      return res.status(400).json({
        success: false,
        message: `Missing required fields: ${missing.join(', ')}`
      });
    }
    next();
  };
};

// Reject malformed MongoDB ObjectId route parameters with 400 Bad Request
exports.validateObjectId = (paramName = 'id') => {
  return (req, res, next) => {
    const id = req.params?.[paramName];
    if (!id || !mongoose.Types.ObjectId.isValid(id)) {
      return res.status(400).json({
        success: false,
        message: `Invalid ${paramName} parameter format`
      });
    }
    next();
  };
};

// Validate exam creation and update payloads for schedule slot and subject constraints
exports.validateExamPayload = (req, res, next) => {
  const { date, startTime, endTime, subjects } = req.body || {};

  const slotError = validateExamSlot(date, startTime, endTime);
  if (slotError) {
    return res.status(400).json({ success: false, message: slotError });
  }

  if (!Array.isArray(subjects) || subjects.length === 0) {
    return res.status(400).json({
      success: false,
      message: 'At least one subject is required in an exam session.'
    });
  }

  for (const subject of subjects) {
    if (!subject || !subject.name || !subject.code || !subject.department) {
      return res.status(400).json({
        success: false,
        message: 'Each subject requires name, code, and department.'
      });
    }
    const studentCount = Number(subject.studentCount);
    const repeaters = Number(subject.repeaters ?? 0);
    if (!Number.isFinite(studentCount) || studentCount <= 0 || !Number.isFinite(repeaters) || repeaters < 0) {
      return res.status(400).json({
        success: false,
        message: 'Subject studentCount must be positive and repeaters must be non-negative.'
      });
    }
  }

  next();
};

// Parse optional page and limit query parameters into skip/limit values
exports.buildPagination = (query = {}) => {
  if (query.page === undefined && query.limit === undefined) {
    return null;
  }
  const page = Math.max(1, parseInt(query.page, 10) || 1);
  const limit = Math.min(200, Math.max(1, parseInt(query.limit, 10) || 25));
  return {
    page,
    limit,
    skip: (page - 1) * limit
  };
};