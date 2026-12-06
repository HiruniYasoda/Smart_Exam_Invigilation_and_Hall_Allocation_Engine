const AssignmentRequest = require('../models/AssignmentRequest');
const Exam = require('../models/Exam');
const Hall = require('../models/Hall');
const Lecturer = require('../models/Lecturer');
const { createNotification } = require('../utils/notificationMessage');
const { findLecturerForUser } = require('../utils/lecturerResolver');
const { withTransaction } = require('../utils/transaction');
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

// Find ranked, conflict-free replacement lecturers for a specific assignment slot
async function findReplacementCandidates(assignment) {
  const [lecturers, sameDateAssignments] = await Promise.all([
    Lecturer.find().lean(),
    AssignmentRequest.find({
      date: assignment.date,
      status: { $nin: ['Finished', 'Rejected'] },
      _id: { $ne: assignment._id }
    }).lean()
  ]);

  const busyMap = new Map();
  for (const existing of sameDateAssignments) {
    const slot = { date: existing.date, startTime: existing.startTime, endTime: existing.endTime };
    for (const staffId of [...(existing.supervisors || []), ...(existing.invigilators || [])]) {
      const key = staffId.toString();
      if (!busyMap.has(key)) busyMap.set(key, []);
      busyMap.get(key).push(slot);
    }
  }

  const currentAssigned = new Set([
    ...(assignment.supervisors || []).map(id => id.toString()),
    ...(assignment.invigilators || []).map(id => id.toString())
  ]);

  return lecturers
    .filter(l => {
      if (l.isTL || currentAssigned.has(l._id.toString())) return false;
      const hydrated = { ...l, assignments: busyMap.get(l._id.toString()) || [] };
      return allocationService.isLecturerAvailable(hydrated, assignment.date, assignment.startTime, assignment.endTime);
    })
    .sort((a, b) => {
      const loadDiff = allocationService.getEffectiveDutyCount(a) - allocationService.getEffectiveDutyCount(b);
      return loadDiff || (allocationService.getNumericalRank(a) - allocationService.getNumericalRank(b));
    })
    .slice(0, 10)
    .map(l => ({ _id: l._id, name: l.name, email: l.email, department: l.department, rank: l.rank, dutyCount: l.dutyCount || 0 }));
}

// Update the workflow status of an assignment request, alerting admins and suggesting replacements on rejection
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

    let suggestedReplacements = [];
    if (status === 'Rejected') {
      suggestedReplacements = await findReplacementCandidates(updated);
      try {
        const who = lecturer?.name || req.user.username || 'A lecturer';
        await createNotification(
          null,
          `${who} rejected exam duty for ${updated.subjectCode} on ${updated.date} (${updated.startTime}–${updated.endTime}). Please reassign.`,
          'warning',
          'Exam Duty Rejected'
        );
      } catch (e) {
        console.error('Rejection notification error:', e.message);
      }
    }

    res.status(200).json({
      success: true,
      message: 'Status updated successfully',
      updated,
      ...(suggestedReplacements.length > 0 ? { suggestedReplacements } : {})
    });
  } catch (err) {
    console.error('updateRequestStatus error:', err);
    res.status(500).json({ success: false, message: 'Failed to update request status' });
  }
};

// Suggest available conflict-free replacement lecturers for a given assignment ID
const suggestReplacementStaff = async (req, res) => {
  try {
    const assignment = await AssignmentRequest.findById(req.params.id);
    if (!assignment) {
      return res.status(404).json({ success: false, message: 'Assignment not found' });
    }
    const candidates = await findReplacementCandidates(assignment);
    res.status(200).json({ success: true, candidates });
  } catch (err) {
    console.error('suggestReplacementStaff error:', err);
    res.status(500).json({ success: false, message: 'Failed to find replacement candidates' });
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

// Separate locked/overridden/finished subjects from open subjects and hydrate existing staff load
function partitionLockedAssignments(exams, existingAssignments, lecturers, halls) {
  const lockedKeys = new Set();
  const previousMap = new Map();

  for (const existing of existingAssignments) {
    const key = `${existing.examId.toString()}_${existing.subjectCode}`;
    previousMap.set(key, existing);

    const isLocked =
      existing.isOverridden ||
      existing.status === 'Finished' ||
      existing.status === 'Accepted';

    if (isLocked) {
      lockedKeys.add(key);
      const slot = { date: existing.date, startTime: existing.startTime, endTime: existing.endTime };
      for (const staffId of [...(existing.supervisors || []), ...(existing.invigilators || [])]) {
        const lec = lecturers.find(l => l._id.toString() === staffId.toString());
        if (lec) {
          lec.assignments = [...(lec.assignments || []), slot];
        }
      }
    }
  }

  const unlockedExams = [];
  for (const exam of exams) {
    const openSubjects = (exam.subjects || []).filter(
      s => !lockedKeys.has(`${exam._id.toString()}_${s.code}`)
    );
    if (openSubjects.length > 0) {
      unlockedExams.push({
        _id: exam._id,
        date: exam.date,
        startTime: exam.startTime,
        endTime: exam.endTime,
        subjects: openSubjects
      });
    }
  }

  // Strip bookings belonging ONLY to unlocked exam+subject pairs so locked/finished hall bookings remain protected
  const unlockedKeys = new Set(
    unlockedExams.flatMap(e => e.subjects.map(s => `${e._id.toString()}_${s.code}`))
  );
  const sanitizedHalls = halls.map(h => ({
    ...h,
    bookings: (h.bookings || []).filter(b => {
      if (!b.examId || !b.subject) return true;
      return !unlockedKeys.has(`${b.examId.toString()}_${b.subject}`);
    })
  }));

  return { unlockedExams, sanitizedHalls, previousMap };
}

// Recompute and sync persistent dutyCount on all Lecturer documents from active/finished assignments
async function syncLecturerDutyCounts(sessionOpt = {}) {
  const counts = new Map();
  const activeAssignments = await AssignmentRequest.find(
    { status: { $in: ['Assigned', 'Accepted', 'Finished'] } },
    'supervisors invigilators',
    sessionOpt
  ).lean();

  for (const a of activeAssignments) {
    for (const id of [...(a.supervisors || []), ...(a.invigilators || [])]) {
      const key = id.toString();
      counts.set(key, (counts.get(key) || 0) + 1);
    }
  }

  const lecturers = await Lecturer.find({}, '_id', sessionOpt).lean();
  await Promise.all(
    lecturers.map(l =>
      Lecturer.updateOne(
        { _id: l._id },
        { $set: { dutyCount: counts.get(l._id.toString()) || 0 } },
        sessionOpt
      )
    )
  );
}

// Dispatch duty notifications only for lecturers whose assignment changed or is newly created
async function diffAndNotifyDutyChanges(previousMap, nextAssignments) {
  for (const alloc of nextAssignments) {
    const key = `${alloc.examId.toString()}_${alloc.subjectCode}`;
    const prev = previousMap.get(key);
    const prevSupSet = new Set((prev?.supervisors || []).map(id => id.toString()));
    const prevInvSet = new Set((prev?.invigilators || []).map(id => id.toString()));
    const hallChanged = Boolean(prev && (prev.hall || '') !== (alloc.hall || ''));

    const staffRoles = [
      ...alloc.supervisorIds.map(id => ({ id, role: 'Supervisor', wasSame: !hallChanged && prevSupSet.has(id.toString()) })),
      ...alloc.invigilatorIds.map(id => ({ id, role: 'Invigilator', wasSame: !hallChanged && prevInvSet.has(id.toString()) }))
    ];

    for (const { id, role, wasSame } of staffRoles) {
      if (wasSame) continue;
      try {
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
}

// Automatically allocate halls, supervisors, and invigilators for open unlocked exam subjects inside a transaction
const autoAssignInvigilators = async (req, res) => {
  try {
    const exams = await Exam.find({ status: { $nin: ['Finished', 'Locked'] } });
    const lecturers = await Lecturer.find().lean();
    const halls = await Hall.find().lean();

    if (exams.length === 0) {
      return res.status(200).json({ 
        success: true, 
        message: 'No open exam sessions found for allocation.', 
        data: [] 
      });
    }

    const existingAssignments = await AssignmentRequest.find().lean();
    const { unlockedExams, sanitizedHalls, previousMap } = partitionLockedAssignments(
      exams,
      existingAssignments,
      lecturers,
      halls
    );

    if (unlockedExams.length === 0) {
      return res.status(200).json({
        success: true,
        message: 'All open exam subjects are already locked, accepted, or manually overridden.',
        data: [],
        warnings: []
      });
    }

    const { assignments, warnings } = allocationService.autoAllocateStaff(unlockedExams, lecturers, sanitizedHalls);

    // Persist allocations, exam metadata, hall bookings, and duty counts atomically
    await withTransaction(async (session) => {
      const sessionOpt = session ? { session } : {};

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
            status: 'Assigned',
            isOverridden: false
          },
          { upsert: true, new: true, ...sessionOpt }
        );

        const examDoc = exams.find(e => e._id.toString() === alloc.examId.toString());
        if (examDoc) {
          const subjectDoc = examDoc.subjects.find(s => s.code === alloc.subjectCode);
          if (subjectDoc) {
            subjectDoc.assignedHall = alloc.hall || '';
            subjectDoc.assignedSupervisor = alloc.supervisorNames.join(', ');
            subjectDoc.assignedInvigilator = alloc.invigilatorNames.join(', ');
          }
        }

        await Hall.updateMany(
          { 'bookings.examId': alloc.examId, 'bookings.subject': alloc.subjectCode },
          { $pull: { bookings: { examId: alloc.examId, subject: alloc.subjectCode } } },
          sessionOpt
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
            },
            sessionOpt
          );
        }
      }

      await Promise.all(exams.map(e => e.save(sessionOpt)));
      await syncLecturerDutyCounts(sessionOpt);
    });

    await diffAndNotifyDutyChanges(previousMap, assignments);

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
  suggestReplacementStaff,
  markSessionAsFinished,
  checkConflicts,
  autoAssignInvigilators
};
