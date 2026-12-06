/**
 * Time utility functions for exam scheduling, validation, and collision detection.
 */

// Parse an HH:MM or H:MM 24-hour time string into minutes since midnight (returns null if invalid)
exports.parseTimeToMinutes = (timeStr) => {
  if (typeof timeStr !== 'string') return null;
  const match = timeStr.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!match) return null;

  const hours = Number(match[1]);
  const minutes = Number(match[2]);
  if (hours < 0 || hours > 23 || minutes < 0 || minutes > 59) return null;

  return hours * 60 + minutes;
};

// Check whether a string is a valid YYYY-MM-DD calendar date
exports.isValidDateFormat = (dateStr) => {
  if (typeof dateStr !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr.trim())) {
    return false;
  }
  const [y, m, d] = dateStr.trim().split('-').map(Number);
  const parsed = new Date(Date.UTC(y, m - 1, d));
  return (
    parsed.getUTCFullYear() === y &&
    parsed.getUTCMonth() === m - 1 &&
    parsed.getUTCDate() === d
  );
};

// Validate an exam date and time range, returning an error message string or null if valid
exports.validateExamSlot = (date, startTime, endTime) => {
  if (!exports.isValidDateFormat(date)) {
    return 'Exam date must be a valid YYYY-MM-DD date.';
  }
  const startMins = exports.parseTimeToMinutes(startTime);
  const endMins = exports.parseTimeToMinutes(endTime);
  if (startMins === null || endMins === null) {
    return 'Start time and end time must use valid HH:MM 24-hour format.';
  }
  if (endMins <= startMins) {
    return 'Exam endTime must be strictly after startTime.';
  }
  return null;
};

// Check whether two time intervals on the same day overlap using numeric minute comparisons
exports.hasTimeOverlap = (start1, end1, start2, end2) => {
  if (!start1 || !end1 || !start2 || !end2) return false;
  const s1 = exports.parseTimeToMinutes(start1);
  const e1 = exports.parseTimeToMinutes(end1);
  const s2 = exports.parseTimeToMinutes(start2);
  const e2 = exports.parseTimeToMinutes(end2);

  if (s1 === null || e1 === null || s2 === null || e2 === null) {
    return !(end1 <= start2 || start1 >= end2);
  }
  return !(e1 <= s2 || s1 >= e2);
};

// Compare two slot objects for date match and overlapping time ranges
exports.isTimeOverlap = (slot1, slot2) => {
  if (!slot1 || !slot2) return false;
  if (slot1.date && slot2.date && slot1.date !== slot2.date) return false;

  return exports.hasTimeOverlap(slot1.startTime, slot1.endTime, slot2.startTime, slot2.endTime);
};

// Format a Date object into an HH:MM UTC string
exports.formatTime = (date) => {
  return date.toISOString().split('T')[1].slice(0, 5);
};

// Return today's UTC date formatted as YYYY-MM-DD
exports.getTodayDate = () => {
  return new Date().toISOString().split('T')[0];
};
