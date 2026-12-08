import { describe, it, beforeEach, afterEach } from 'node:test';
import assert from 'node:assert/strict';
import * as academicService from './academic.service.js';
import { prisma } from '../../../lib/prisma.js';

describe('Academic Service - date rules', () => {
  const schoolId = 'sch_test_123';
  const year = {
    id: 'ay_1',
    schoolId,
    name: '2026-2027',
    startDate: new Date('2026-09-01T00:00:00.000Z'),
    endDate: new Date('2027-06-30T00:00:00.000Z'),
    isCurrent: true,
    createdAt: new Date(),
    updatedAt: new Date(),
    terms: [],
    _count: { sections: 0 },
  };
  let originalFindFirst: typeof prisma.academicYear.findFirst;
  let originalTermFindFirst: typeof prisma.term.findFirst;

  beforeEach(() => {
    originalFindFirst = prisma.academicYear.findFirst;
    originalTermFindFirst = prisma.term.findFirst;
    prisma.academicYear.findFirst = (async () => year) as any;
  });

  afterEach(() => {
    prisma.academicYear.findFirst = originalFindFirst;
    prisma.term.findFirst = originalTermFindFirst;
  });

  it('rejects an academic year whose start is after its end', async () => {
    await assert.rejects(
      academicService.createAcademicYear(schoolId, {
        name: '2026-2027',
        startDate: new Date('2027-06-01'),
        endDate: new Date('2026-06-01'),
        isCurrent: true,
      }),
      { message: 'Start date must be before end date.', statusCode: 400 }
    );
  });

  it('validates the merged range when only one date is updated', async () => {
    await assert.rejects(
      academicService.updateAcademicYear(schoolId, 'ay_1', { startDate: new Date('2027-07-01') }),
      { message: 'Start date must be before end date.', statusCode: 400 }
    );
  });

  it('rejects a term outside the academic year', async () => {
    await assert.rejects(
      academicService.createTerm(schoolId, 'ay_1', {
        name: 'Summer Term',
        startDate: new Date('2027-07-01'),
        endDate: new Date('2027-08-31'),
      }),
      { message: 'Term dates must fall within the academic year timeframe.', statusCode: 400 }
    );
  });

  it('rejects a term update that would move it outside the year', async () => {
    prisma.term.findFirst = (async () => ({
      id: 't_1',
      schoolId,
      academicYearId: 'ay_1',
      name: 'Term 1',
      startDate: new Date('2026-09-01'),
      endDate: new Date('2026-12-15'),
    })) as any;
    await assert.rejects(academicService.updateTerm(schoolId, 'ay_1', 't_1', { endDate: new Date('2027-08-01') }), {
      statusCode: 400,
    });
  });

  it('refuses to delete a year that still has sections', async () => {
    prisma.academicYear.findFirst = (async () => ({ ...year, _count: { sections: 2 } })) as any;
    await assert.rejects(academicService.deleteAcademicYear(schoolId, 'ay_1'), { statusCode: 409 });
  });
});
