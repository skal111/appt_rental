import { describe, it, expect } from 'vitest';
import { buildTenantEmail, type Submission } from './emails.js';
import type { Decision, ScanResult } from './scan.js';

const scan: ScanResult = {
  reasonText: 'Income low',
  parties: [
    {
      partyIndex: 0,
      documents: [],
      monthlyGrossIncomeChf: 3000,
      incomeConfidence: 'high',
      certificateIssueDate: null,
      certificateShowsProsecutions: null,
      certificateConfidence: 'high',
      incomeDiscrepancyFlag: false,
    },
    {
      partyIndex: 1,
      documents: [],
      monthlyGrossIncomeChf: 2000,
      incomeConfidence: 'high',
      certificateIssueDate: null,
      certificateShowsProsecutions: null,
      certificateConfidence: 'high',
      incomeDiscrepancyFlag: true,
    },
  ],
};
const sub: Submission = {
  id: 'ULID1',
  status: 'REJECTED',
  lang: 'en',
  moveInDate: '2026-01-01',
  parties: [
    { fullName: 'Ann <A>', email: 'a@x.ch', phone: '1', declaredMonthlyIncomeChf: 3500, documents: [] },
    { fullName: 'Bob B', email: 'b@x.ch', phone: '2', declaredMonthlyIncomeChf: 2500, documents: [] },
  ],
  furniture: { items: [{ id: 'sofa', name: { fr: 'Canapé', en: 'Sofa' }, priceChf: 300 }], totalChf: 300 },
  scan,
};
const rejected: Decision = {
  status: 'REJECTED',
  reasons: [
    { code: 'INCOME_BELOW_THRESHOLD', combinedIncome: 5000, threshold: 6300 },
    { code: 'PROSECUTIONS_RECORDED', partyIndex: 1 },
  ],
};
const links = [{ partyIndex: 0, docId: 'identity', url: 'https://s3.example/x?sig=1' }];

describe('buildTenantEmail', () => {
  it('lists parties, combined income, furniture, reasons and links in French', () => {
    const e = buildTenantEmail(sub, rejected, 'fr', { links, incomeThresholdChf: 6300 });
    expect(e.subject).toBe('Candidature rejetée');
    for (const s of [
      'Ann <A>',
      'Bob B',
      'CHF 6000',
      'CHF 5000',
      'CHF 6300',
      'Canapé',
      'CHF 300',
      'Poursuites enregistrées',
      'https://s3.example/x?sig=1',
    ]) {
      expect(e.text).toContain(s);
    }
    expect(e.html).toContain('Ann &lt;A&gt;');
    expect(e.html).not.toContain('Ann <A>');
  });
  it('uses English and the matching subject per outcome', () => {
    expect(buildTenantEmail(sub, { status: 'PASSED' }, 'en').subject).toBe(
      'Application ready to forward to the agency',
    );
    const r = buildTenantEmail(sub, { status: 'NEEDS_REVIEW', reasons: ['AI budget reached'] }, 'en');
    expect(r.subject).toBe('Application needs manual review');
    expect(r.text).toContain('AI budget reached');
    const n = buildTenantEmail({ ...sub, scan: undefined }, undefined, 'en', { links });
    expect(n.subject).toBe('New application');
    expect(n.text).not.toContain('Extracted');
  });
  it('handles a single party with no furniture and never attaches files', () => {
    const e = buildTenantEmail(
      { ...sub, parties: [sub.parties[0]!], furniture: { items: [], totalChf: 0 } },
      undefined,
      'en',
      { kind: 'received' },
    );
    expect(e.text).toContain('No furniture selected');
    expect(e.text).toContain('CHF 3500');
    expect(e).not.toHaveProperty('attachments');
  });
  it('a positive email tells the Tenant where to download the combined PDF, by submission id', () => {
    const file = { bucket: 's3-apt_rental-approved-123', key: 'ULID1.pdf' };
    for (const lang of ['fr', 'en'] as const) {
      const e = buildTenantEmail({ ...sub, status: 'PASSED' }, { status: 'PASSED' }, lang, { approvedPdf: file });
      for (const body of [e.text, e.html]) {
        expect(body).toContain('ULID1');
        expect(body).toContain('s3://s3-apt_rental-approved-123/ULID1.pdf');
      }
    }
    const other = buildTenantEmail(sub, rejected, 'en', { approvedPdf: file });
    expect(other.text).not.toContain('s3://');
  });
});
