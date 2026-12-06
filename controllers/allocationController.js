const AssignmentRequest = require('../models/AssignmentRequest');
const Exam = require('../models/Exam');
const Lecturer = require('../models/Lecturer');
const Hall = require('../models/Hall');
const OverrideLog = require('../models/OverrideLog');
const { withTransaction } = require('../utils/transaction');

// Log a manual administrative override event
exports.logOverrides = async (req, res) => {
  try {
    const { action, target, targetId, details } = req.body;

    if (!action || !target || !targetId) {
      return res.status(400).json({ success: false, message: 'Missing required fields' });
    }

    const log = await OverrideLog.create({
      user: req.user._id || req.user.id,
      action,
      target,
      targetId,
      details
    });

    return res.status(201).json({ success: true, message: 'Override logged', log });
  } catch (error) {
    console.error('Error logging override:', error);
    res.status(500).json({ success: false, message: 'Internal server error' });
  }
};

// Manually override an exam allocation's staff or hall inside a transaction and mark it locked
exports.overrideAllocation = async (req, res) => {
  try {
    const { assignmentId, supervisorIds, invigilatorIds, hall, reason } = req.body;

    if (!assignmentId) {
      return res.status(400).json({ success: false, message: 'assignmentId is required' });
    }

    const txResult = await withTransaction(async (session) => {
      const sessionOpt = session ? { session } : {};
      const assignment = await AssignmentRequest.findById(assignmentId, null, sessionOpt);
      if (!assignment) {
        return { notFound: true };
      }

      const nextSupervisors = Array.isArray(supervisorIds) ? supervisorIds : assignment.supervisors;
      const nextInvigilators = Array.isArray(invigilatorIds) ? invigilatorIds : assignment.invigilators;
      const nextHallName = hall !== undefined ? hall : assignment.hall;

      let resolvedHallId = assignment.hallId;
      if (hall !== undefined) {
        const hallDoc = hall ? await Hall.findOne({ name: hall }, null, sessionOpt) : null;
        resolvedHallId = hallDoc?._id || null;
      }

      assignment.supervisors = nextSupervisors;
      assignment.invigilators = nextInvigilators;
      assignment.hall = nextHallName;
      assignment.hallId = resolvedHallId;
      assignment.isOverridden = true;
      await assignment.save(sessionOpt);

      const [supDocs, invDocs] = await Promise.all([
        Lecturer.find({ _id: { $in: nextSupervisors } }, 'name', sessionOpt),
        Lecturer.find({ _id: { $in: nextInvigilators } }, 'name', sessionOpt)
      ]);

      const supervisorNames = supDocs.map(s => s.name);
      const invigilatorNames = invDocs.map(i => i.name);

      // Sync Exam subject display fields
      const exam = await Exam.findById(assignment.examId, null, sessionOpt);
      if (exam) {
        const subject = exam.subjects.find(s => s.code === assignment.subjectCode);
        if (subject) {
          if (hall !== undefined) {
            subject.assignedHall = nextHallName || '';
          }
          subject.assignedSupervisor = supervisorNames.join(', ');
          subject.assignedInvigilator = invigilatorNames.join(', ');
          await exam.save(sessionOpt);
        }
      }

      // Update hall bookings: remove old booking for this exam+subject, add new one
      await Hall.updateMany(
        { 'bookings.examId': assignment.examId, 'bookings.subject': assignment.subjectCode },
        { $pull: { bookings: { examId: assignment.examId, subject: assignment.subjectCode } } },
        sessionOpt
      );

      if (resolvedHallId) {
        await Hall.findByIdAndUpdate(
          resolvedHallId,
          {
            $push: {
              bookings: {
                date: assignment.date,
                startTime: assignment.startTime,
                endTime: assignment.endTime,
                subject: assignment.subjectCode,
                examId: assignment.examId
              }
            }
          },
          sessionOpt
        );
      }

      const createdLogs = await OverrideLog.create(
        [{
          user: req.user._id || req.user.id,
          action: 'MANUAL_OVERRIDE',
          target: 'AssignmentRequest',
          targetId: assignment._id.toString(),
          details: {
            subjectCode: assignment.subjectCode,
            subjectName: assignment.subjectName,
            date: assignment.date,
            hall: nextHallName || 'TBD',
            supervisors: supervisorNames,
            invigilators: invigilatorNames,
            reason: reason || ''
          }
        }],
        sessionOpt
      );

      const populated = await AssignmentRequest.findById(assignment._id, null, sessionOpt)
        .populate('examId')
        .populate('supervisors', 'name email rank')
        .populate('invigilators', 'name email rank');

      return { populated, log: createdLogs[0] };
    });

    if (txResult?.notFound) {
      return res.status(404).json({ success: false, message: 'Assignment not found' });
    }

    res.status(200).json({
      success: true,
      message: 'Allocation overridden successfully',
      assignment: txResult.populated,
      log: txResult.log
    });
  } catch (error) {
    console.error('overrideAllocation error:', error);
    res.status(500).json({ success: false, message: 'Failed to override allocation' });
  }
};

// Retrieve the most recent manual override audit logs
exports.getOverrideLogs = async (req, res) => {
  try {
    const logs = await OverrideLog.find()
      .populate('user', 'username email role')
      .sort({ timestamp: -1 })
      .limit(100);

    res.status(200).json({ success: true, logs });
  } catch (error) {
    console.error('getOverrideLogs error:', error);
    res.status(500).json({ success: false, message: 'Failed to retrieve override logs' });
  }
};
