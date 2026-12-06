const AssignmentRequest = require('../models/AssignmentRequest');
const Exam = require('../models/Exam');
const Hall = require('../models/Hall');
const Lecturer = require('../models/Lecturer');
const { createNotification } = require('../utils/notificationMessage');
const { findLecturerForUser } = require('../utils/lecturerResolver');
const allocationService = require('../services/allocationService');

/**
 * Controller: Assignment, Invigilation, and Session Lifecycle Management
 */

// Create a manual assignment request for an exam subject
const createRequest = async (req, res) => {
  try {
    const { examId, subjectCode, subjectName, date, startTime, endTime, supervisors, invigilators, hall } = req.body;

    if (!examId || !subjectCode || !date || !startTime || !endTime) {
      return res.status(400).json({ 
        success: false, 
        message: 'Required fields missing: examId, subjectCode, date, startTime, and endTime are mandatory.' 
      });
    }

    const newRequest = new AssignmentRequest({
      examId,
      subjectCode,
      subjectName,
      date,
      startTime,
      endTime,
      hall,
      supervisors: supervisors || [],
      invigilators: invigilators || [],
      status: 'Assigned'
    });

    const savedRequest = await newRequest.save();

    return res.status(201).json({
      success: true,
      message: 'Assignment request created successfully',
      request: savedRequest,
    });
  } catch (error) {
    console.error('Error creating assignment request:', error);
    return res.status(500).json({ success: false, message: 'Server error processing assignment request' });
  }
};

// Retrieve the logged-in lecturer's assigned exam duties
const getLecturerSchedule = async (req, res) => {
  try {
    const lecturer = await findLecturerForUser(req.user);
    const targetId = lecturer?._id || req.user._id || req.user.id;

    const schedule = await AssignmentRequest.find({
      $or: [
        { supervisors: targetId },
        { invigilators: targetId }
      ]
    })
      .populate('examId')
      .populate('supervisors', 'name email rank')
      .populate('invigilators', 'name email rank')
      .sort({ date: 1, startTime: 1 });

    res.status(200).json({ success: true, lecturerId: lecturer?._id || null, schedule });
  } catch (err) {
    console.error('getLecturerSchedule error:', err);
    res.status(500).json({ success: false, message: 'Failed to retrieve lecturer schedule' });
  }
};

// Retrieve all assignment requests for administrative review
const viewAllRequests = async (req, res) => {
  try {
    const requests = await AssignmentRequest.find()
      .populate('examId')
      .populate('supervisors', 'name email rank')
      .populate('invigilators', 'name email rank');

    res.status(200).json({ success: true, requests });
  } catch (err) {
    console.error('viewAllRequests error:', err);
    res.status(500).json({ success: false, message: 'Failed to retrieve assignment requests' });
  }
};

// Update the workflow status of an assignment request with ownership enforcement
const updateRequestStatus = async (req, res) => {
  try {
    const { status } = req.body;
    const allowedStatuses = ['pending', 'Accepted', 'Assigned', 'Rejected', 'Finished'];

    if (!status || !allowedStatuses.includes(status)) {
      return res.status(400).json({ 
        success: false, 
        message: `Invalid status. Allowed values: ${allowedStatuses.join(', ')}` 
      });
    }

    const request = await AssignmentRequest.findById(req.params.id);
    if (!request) {
      return res.status(404).json({ success: false, message: 'Assignment request not found' });
    }

    // Server-side ownership / role authorization check
    const userRole = (req.user.role || '').toLowerCase();
    const lecturer = await findLecturerForUser(req.user);
    const ownerIds = new Set([
      req.user._id?.toString(),
      req.user.id?.toString(),
      lecturer?._id?.toString()
    ].filter(Boolean));

    const isOwner =
      (request.supervisors || []).some(id => ownerIds.has(id.toString())) ||
      (request.invigilators || []).some(id => ownerIds.has(id.toString()));

    if (userRole !== 'admin' && !isOwner) {
      return res.status(403).json({ success: false, message: 'Forbidden: You cannot modify this assignment' });
    }

    request.status = status;
    const updated = await request.save();

    res.status(200).json({ success: true, message: 'Status updated successfully', updated });
  } catch (err) {
    console.error('updateRequestStatus error:', err);
    res.status(500).json({ success: false, message: 'Failed to update request status' });
  }
};

// Mark an exam subject session as finished and sync exam status when all subjects finish
const markSessionAsFinished = async (req, res) => {
  try {
    const { examId, subjectCode } = req.body;

    if (!examId || !subjectCode) {
      return res.status(400).json({ success: false, message: 'examId and subjectCode are required' });
    }

    const exam = await Exam.findById(examId);
    if (!exam) {
      return res.status(404).json({ success: false, message: 'Exam session not found' });
    }

    const subject = exam.subjects.find(sub => sub.code === subjectCode);
    if (!subject) {
      return res.status(404).json({ success: false, message: `Subject code ${subjectCode} not found in this exam` });
    }

    // Role and assignment ownership verification
    const userRole = (req.user.role || '').toLowerCase();
    if (userRole !== 'admin' && userRole !== 'lecturer') {
      return res.status(403).json({ success: false, message: 'Forbidden: Insufficient privileges' });
    }

    if (userRole === 'lecturer') {
      const lecturer = await findLecturerForUser(req.user);
      const ownerIds = new Set([
        req.user._id?.toString(),
        req.user.id?.toString(),
        lecturer?._id?.toString()
      ].filter(Boolean));

      const relatedAssignments = await AssignmentRequest.find({ examId, subjectCode }).lean();
      const isAssigned = relatedAssignments.some(a =>
        (a.supervisors || []).some(id => ownerIds.has(id.toString())) ||
        (a.invigilators || []).some(id => ownerIds.has(id.toString()))
      );

      if (!isAssigned) {
        return res.status(403).json({ success: false, message: 'Forbidden: You are not assigned to this exam session' });
      }
    }

    // Update session status in DB
    await AssignmentRequest.updateMany(
      { examId, subjectCode },
      { $set: { status: 'Finished' } }
    );

    // Mark parent Exam as Finished if every subject in the session is finished
    const examAssignments = await AssignmentRequest.find({ examId }).lean();
    const allFinished =
      exam.subjects.length > 0 &&
      exam.subjects.every(sub =>
        examAssignments.some(a => a.subjectCode === sub.code && a.status === 'Finished')
      );
    if (allFinished && exam.status !== 'Finished') {
      exam.status = 'Finished';
      await exam.save();
    }

    const requiredCount = (subject.studentCount || 0) + (subject.repeaters || 0);
    const halls = await Hall.find();
    const availableHalls = allocationService.findAvailableHalls(
      halls,
      exam.date,
      exam.startTime,
      exam.endTime,
      requiredCount
    );

    const result = {
      success: true,
      message: 'Exam session marked as finished successfully.',
      examId,
      subjectCode,
      availableHallsCount: availableHalls.length,
      suitableHallsAvailable: availableHalls.length > 0
    };

    if (availableHalls.length === 0) {
      const warning = `No suitable hall meeting capacity (${requiredCount}) found for ${subject.name} (${subjectCode}) on ${exam.date}`;
      try {
        await createNotification(req.user._id || req.user.id, warning);
      } catch (e) {
        console.error('Notification dispatch error:', e.message);
      }
      result.warning = warning;
    }

    return res.status(200).json(result);
  } catch (error) {
    console.error('markSessionAsFinished error:', error);
    res.status(500).json({ success: false, message: 'Failed to mark session as finished' });
  }
};

// Scan active assignments for overlapping staff or hall allocations
const checkConflicts = async (req, res) => {
  try {
    const { date } = req.query;
    const filter = {
      status: { $nin: ['Finished', 'Rejected'] },
      ...(date ? { date } : {})
    };

    const assignments = await AssignmentRequest.find(filter);
    const conflicts = [];

    // Detect overlapping supervisor/invigilator allocations on the same date
    for (let i = 0; i < assignments.length; i++) {
      for (let j = i + 1; j < assignments.length; j++) {
        const a1 = assignments[i];
        const a2 = assignments[j];

        if (a1.date === a2.date && allocationService.checkTimeOverlap(a1.startTime, a1.endTime, a2.startTime, a2.endTime)) {
          // Check shared supervisors
          const commonSupervisors = (a1.supervisors || []).filter(s =>
            (a2.supervisors || []).some(s2 => s2.toString() === s.toString())
          );

          if (commonSupervisors.length > 0) {
            conflicts.push({
              type: 'SUPERVISOR_COLLISION',
              date: a1.date,
              subjects: [a1.subjectCode, a2.subjectCode],
              conflictingStaffIds: commonSupervisors
            });
          }

          const commonInvigilators = (a1.invigilators || []).filter(inv =>
            (a2.invigilators || []).some(inv2 => inv2.toString() === inv.toString())
          );

          if (commonInvigilators.length > 0) {
            conflicts.push({
              type: 'INVIGILATOR_COLLISION',
              date: a1.date,
              subjects: [a1.subjectCode, a2.subjectCode],
              conflictingStaffIds: commonInvigilators
            });
          }

          if (a1.hall && a2.hall && a1.hall === a2.hall) {
            conflicts.push({
              type: 'HALL_COLLISION',
              date: a1.date,
              hall: a1.hall,
              subjects: [a1.subjectCode, a2.subjectCode]
            });
          }
        }
      }
    }

    res.status(200).json({ success: true, count: conflicts.length, conflicts });
  } catch (err) {
    console.error('checkConflicts error:', err);
    res.status(500).json({ success: false, message: 'Failed to calculate scheduling conflicts' });
  }
};

// Automatically allocate halls, supervisors, and invigilators for all open exams
const autoAssignInvigilators = async (req, res) => {
  try {
    const exams = await Exam.find({ status: { $ne: 'Finished' } });
    const lecturers = await Lecturer.find().lean();
    const halls = await Hall.find().lean();

    if (exams.length === 0) {
      return res.status(200).json({ 
        success: true, 
        message: 'No open exam sessions found for allocation.', 
        data: [] 
      });
    }

    const openExamIds = new Set(exams.map(e => e._id.toString()));
    const sanitizedHalls = halls.map(h => ({
      ...h,
      bookings: (h.bookings || []).filter(b => !b.examId || !openExamIds.has(b.examId.toString()))
    }));

    const { assignments, warnings } = allocationService.autoAllocateStaff(exams, lecturers, sanitizedHalls);

    // Persist allocations, exam metadata, and synced hall bookings
    for (const alloc of assignments) {
      await AssignmentRequest.findOneAndUpdate(
        { examId: alloc.examId, subjectCode: alloc.subjectCode },
        {
          examId: alloc.examId,
          subjectCode: alloc.subjectCode,
          subjectName: alloc.subjectName,
          department: alloc.department,
          studentCount: alloc.studentCount,
          date: alloc.date,
          startTime: alloc.startTime,
          endTime: alloc.endTime,
          hallId: alloc.hallId || null,
          hall: alloc.hall || '',
          supervisors: alloc.supervisorIds,
          invigilators: alloc.invigilatorIds,
          status: 'Assigned'
        },
        { upsert: true, new: true }
      );

      // Sync summary fields onto the Exam subject subdocument
      const examDoc = exams.find(e => e._id.toString() === alloc.examId.toString());
      if (examDoc) {
        const subjectDoc = examDoc.subjects.find(s => s.code === alloc.subjectCode);
        if (subjectDoc) {
          subjectDoc.assignedHall = alloc.hall || '';
          subjectDoc.assignedSupervisor = alloc.supervisorNames.join(', ');
          subjectDoc.assignedInvigilator = alloc.invigilatorNames.join(', ');
        }
      }

      // Remove stale hall bookings for this exam+subject before inserting the current hall booking
      await Hall.updateMany(
        { 'bookings.examId': alloc.examId, 'bookings.subject': alloc.subjectCode },
        { $pull: { bookings: { examId: alloc.examId, subject: alloc.subjectCode } } }
      );

      if (alloc.hallId) {
        await Hall.updateOne(
          { _id: alloc.hallId },
          {
            $push: {
              bookings: {
                date: alloc.date,
                startTime: alloc.startTime,
                endTime: alloc.endTime,
                subject: alloc.subjectCode,
                examId: alloc.examId
              }
            }
          }
        );
      }
    }

    await Promise.all(exams.map(e => e.save()));

    // Notify each assigned lecturer of their new duty
    for (const alloc of assignments) {
      const allStaffIds = [
        ...alloc.supervisorIds.map(id => ({ id, role: 'Supervisor' })),
        ...alloc.invigilatorIds.map(id => ({ id, role: 'Invigilator' }))
      ];

      for (const { id, role } of allStaffIds) {
        try {
          // Resolve Lecturer._id → User.userId for notification targeting
          const lecturerDoc = await Lecturer.findById(id).select('userId name').lean();
          if (lecturerDoc?.userId) {
            const msg = `You have been assigned as ${role} for ${alloc.subjectName} (${alloc.subjectCode}) on ${alloc.date} ${alloc.startTime}–${alloc.endTime}${alloc.hall ? ` at ${alloc.hall}` : ''}.`;
            await createNotification(lecturerDoc.userId, msg, 'duty', 'Exam Duty Assigned');
          }
        } catch (e) {
          console.error('Lecturer duty notification error:', e.message);
        }
      }
    }

    // Notify administrator of any staffing shortages
    if (warnings.length > 0) {
      for (const warning of warnings) {
        try {
          await createNotification(req.user._id || req.user.id, warning);
        } catch (e) {
          console.error('Notification dispatch error:', e.message);
        }
      }
    }

    res.status(200).json({ 
      success: true, 
      message: 'Automatic allocation completed successfully.', 
      data: assignments,
      warnings 
    });
  } catch (error) {
    console.error('autoAssignInvigilators error:', error);
    res.status(500).json({ success: false, message: 'Auto allocation process failed' });
  }
};

module.exports = {
  createRequest,
  getLecturerSchedule,
  viewAllRequests,
  updateRequestStatus,
  markSessionAsFinished,
  checkConflicts,
  autoAssignInvigilators
};
