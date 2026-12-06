const express = require('express');
const mongoose = require('mongoose');
const router = express.Router();

const DB_STATES = {
  0: 'disconnected',
  1: 'connected',
  2: 'connecting',
  3: 'disconnecting'
};

// Report API and MongoDB readiness status (503 when database is disconnected)
router.get('/health', (req, res) => {
  const readyState = mongoose.connection.readyState;
  const isConnected = readyState === 1;
  res.status(isConnected ? 200 : 503).json({
    success: isConnected,
    status: isConnected ? 'ok' : 'degraded',
    database: DB_STATES[readyState] || 'unknown'
  });
});

// Controllers
const assignmentController = require('../controllers/assignmentController');
const authController = require('../controllers/authController');
const examController = require('../controllers/examController');
const lecturerController = require('../controllers/lecturerController');
const hallController = require('../controllers/hallController');
const allocationController = require('../controllers/allocationController');
const notificationController = require('../controllers/notificationController');
const dutyPayController = require('../controllers/dutyPayController');

// Middlewares
const { authenticate, authorizeRoles } = require('../middlewares/auth');
const { validateObjectId, validateExamPayload } = require('../middlewares/validateRequest');
const { createRateLimiter } = require('../middlewares/security');
const { asyncHandler } = require('../middlewares/asyncHandler');

const authRateLimiter = createRateLimiter({
  windowMs: 15 * 60 * 1000,
  max: 30,
  message: 'Too many authentication attempts. Please try again later.'
});

// ==========================================
// Assignment & Scheduling Routes
// ==========================================
router.post(
  '/assignments/request', 
  authenticate, 
  authorizeRoles('admin', 'lecturer'), 
  asyncHandler(assignmentController.createRequest)
);

router.get(
  '/assignments/lecturer/schedule', 
  authenticate, 
  authorizeRoles('admin', 'lecturer'), 
  asyncHandler(assignmentController.getLecturerSchedule)
);

router.get(
  '/assignments/admin/view', 
  authenticate, 
  authorizeRoles('admin'), 
  asyncHandler(assignmentController.viewAllRequests)
);

router.put(
  '/assignments/status/:id', 
  authenticate, 
  authorizeRoles('admin', 'lecturer'),
  validateObjectId('id'),
  asyncHandler(assignmentController.updateRequestStatus)
);

router.get(
  '/assignments/replacements/:id',
  authenticate,
  authorizeRoles('admin'),
  validateObjectId('id'),
  asyncHandler(assignmentController.suggestReplacementStaff)
);

router.post(
  '/assignments/finish', 
  authenticate, 
  authorizeRoles('admin', 'lecturer'), 
  asyncHandler(assignmentController.markSessionAsFinished)
);

router.get(
  '/assignments/conflicts', 
  authenticate, 
  authorizeRoles('admin', 'lecturer'), 
  asyncHandler(assignmentController.checkConflicts)
);

router.post(
  '/assignments/auto-assign', 
  authenticate, 
  authorizeRoles('admin'), 
  asyncHandler(assignmentController.autoAssignInvigilators)
);

router.post(
  '/assignments/override',
  authenticate,
  authorizeRoles('admin'),
  asyncHandler(allocationController.overrideAllocation)
);

router.get(
  '/assignments/overrides',
  authenticate,
  authorizeRoles('admin'),
  asyncHandler(allocationController.getOverrideLogs)
);

router.post(
  '/assignments/override-log',
  authenticate,
  authorizeRoles('admin'),
  asyncHandler(allocationController.logOverrides)
);

// ==========================================
// Authentication & Account Routes
// ==========================================
router.post('/auth/register', authRateLimiter, asyncHandler(authController.registerUser));
router.post('/auth/login', authRateLimiter, asyncHandler(authController.loginUser));
router.get('/auth/profile', authenticate, asyncHandler(authController.getUserProfile));
router.put('/auth/profile', authenticate, asyncHandler(authController.updateUserProfile));
router.post('/auth/forgot-password', authRateLimiter, asyncHandler(authController.forgotPassword));
router.post('/auth/reset-password', authRateLimiter, asyncHandler(authController.resetPassword));

// Role-specific reporting routes
router.get(
  '/auth/student-timetable', 
  authenticate, 
  authorizeRoles('student', 'admin'), 
  asyncHandler(authController.getStudentTimetable)
);

router.get(
  '/auth/lecturer-notifications', 
  authenticate, 
  authorizeRoles('lecturer', 'admin'), 
  asyncHandler(authController.getLecturerNotifications)
);

router.get(
  '/auth/exam-assignment-report', 
  authenticate, 
  authorizeRoles('admin'), 
  asyncHandler(authController.getExamAssignmentReport)
);

// ==========================================
// Exam Session Management Routes
// ==========================================
router.post('/exams/create', authenticate, authorizeRoles('admin'), validateExamPayload, asyncHandler(examController.createExamSession));
router.get('/exams/all', authenticate, asyncHandler(examController.getAllExamSessions));
router.get('/exams/department', authenticate, asyncHandler(examController.getExamsByDepartment));
router.get('/exams/available-halls', authenticate, asyncHandler(examController.getAvailableHallsAsButtons));
router.put('/exams/update/:id', authenticate, authorizeRoles('admin'), validateObjectId('id'), validateExamPayload, asyncHandler(examController.updateExamSession));
router.delete('/exams/delete/:id', authenticate, authorizeRoles('admin'), validateObjectId('id'), asyncHandler(examController.deleteExamSession));

// ==========================================
// Hall Management Routes
// ==========================================
router.post('/halls/create', authenticate, authorizeRoles('admin'), asyncHandler(hallController.createHall));
router.get('/halls/all', authenticate, asyncHandler(hallController.getAllHalls));
router.put('/halls/update/:id', authenticate, authorizeRoles('admin'), validateObjectId('id'), asyncHandler(hallController.updateHall));
router.delete('/halls/delete/:id', authenticate, authorizeRoles('admin'), validateObjectId('id'), asyncHandler(hallController.deleteHall));

// ==========================================
// Lecturer Directory & Assignment Routes
// ==========================================
router.post('/lecturers/create', authenticate, authorizeRoles('admin'), asyncHandler(lecturerController.createLecturer));
router.put('/lecturers/update/:id', authenticate, authorizeRoles('admin'), validateObjectId('id'), asyncHandler(lecturerController.updateLecturer));
router.delete('/lecturers/delete/:id', authenticate, authorizeRoles('admin'), validateObjectId('id'), asyncHandler(lecturerController.deleteLecturer));
router.get('/lecturers/all', authenticate, asyncHandler(lecturerController.getAllLecturers));
router.get('/lecturers/available', authenticate, asyncHandler(lecturerController.getAvailableLecturers));
router.post('/lecturers/assign', authenticate, authorizeRoles('admin'), asyncHandler(lecturerController.assignLecturer));
router.post('/lecturers/unassign', authenticate, authorizeRoles('admin'), asyncHandler(lecturerController.unassignLecturer));
router.get('/lecturers/schedule', authenticate, authorizeRoles('lecturer', 'admin'), asyncHandler(lecturerController.getLecturerExamSchedule));

// ==========================================
// Notification Routes
// ==========================================
router.post('/notifications/send', authenticate, authorizeRoles('admin'), asyncHandler(notificationController.sendNotification));
router.get('/notifications/admin', authenticate, authorizeRoles('admin'), asyncHandler(notificationController.getAllNotificationsAdmin));
router.get('/notifications/my', authenticate, asyncHandler(notificationController.getMyNotifications));
router.patch('/notifications/:id/read', authenticate, validateObjectId('id'), asyncHandler(notificationController.markAsRead));

// ==========================================
// Duty Pay & Allowance Routes
// ==========================================
router.get('/dutypay/rates', authenticate, authorizeRoles('admin', 'lecturer'), asyncHandler(dutyPayController.getPayRates));
router.put('/dutypay/rates', authenticate, authorizeRoles('admin'), asyncHandler(dutyPayController.updatePayRates));
router.get('/dutypay/summary', authenticate, authorizeRoles('admin'), asyncHandler(dutyPayController.getDutyPaySummary));
router.get('/dutypay/export', authenticate, authorizeRoles('admin'), asyncHandler(dutyPayController.exportDutyPayCsv));

module.exports = router;
