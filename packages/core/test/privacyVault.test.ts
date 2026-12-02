import { describe, it, expect } from 'vitest';
import { PrivacyVaultEngine } from '../src/privacy/PrivacyVaultEngine.js';
import type { StudentPiiRecord } from '@hex-aim/types';

describe('Wave 28: Zero-Knowledge Student Privacy Vault', () => {
  const vault = new PrivacyVaultEngine();

  // Generic fixture (ADR-006): no real names, phone numbers or school details in the repository.
  const studentPii: StudentPiiRecord = {
    studentId: 'stu_aaaaaaaaaaaa',
    fullName: 'Student A Example',
    guardianName: 'Guardian A Example',
    guardianPhone: '+15550100123',
    nationalIdMasked: '0000000******0',
    schoolName: 'Example School',
    dateOfBirth: '2016-01-01',
  };

  it('encrypts student PII with AES-256-GCM and decrypts back accurately', async () => {
    const encrypted = await vault.encryptPii(studentPii);

    expect(encrypted.algorithm).toBe('AES-256-GCM');
    expect(encrypted.ciphertext).toBeDefined();
    expect(encrypted.iv).toBeDefined();
    expect(encrypted.salt).toBeDefined();
    expect(encrypted.tag).toBeDefined();
    expect(encrypted.ciphertext).not.toContain('Student A Example');

    const decrypted = await vault.decryptPii(encrypted);
    expect(decrypted.fullName).toBe('Student A Example');
    expect(decrypted.guardianPhone).toBe('+15550100123');
    expect(decrypted.schoolName).toBe('Example School');
  });

  it('fails decryption if ciphertext is tampered or corrupted', async () => {
    const encrypted = await vault.encryptPii(studentPii);
    const tampered = {
      ...encrypted,
      ciphertext: encrypted.ciphertext.slice(0, -4) + 'AAAA',
    };

    await expect(vault.decryptPii(tampered)).rejects.toThrow();
  });

  it('generates pseudonymized student profile for third-party AI inference', async () => {
    const neuroProfile = {
      hasAdhdTraits: true,
      optimalSprintDurationMins: 8,
      workingMemoryCapacity: 'vulnerable_under_time_pressure',
    };

    const pseudonymized = await vault.pseudonymizeProfile(studentPii, neuroProfile, 'Y4');

    expect(pseudonymized.pseudonymToken).toMatch(/^stu_anon_[a-f0-9]{16}$/);
    expect(pseudonymized.yearGroup).toBe('Y4');
    expect(pseudonymized.neuroProfile.hasAdhdTraits).toBe(true);
    expect(pseudonymized.encryptedPii.ciphertext).toBeDefined();
  });

  it('redacts student PII from natural language prompt before sending to LLM', () => {
    const rawPrompt = 'Evaluate worksheet for Student A Example. Contact Guardian A Example at +15550100123 if assistance is needed.';
    const token = 'stu_anon_9f8a1234b5c67890';

    const redacted = vault.redactPromptForLlm(rawPrompt, studentPii, token);

    expect(redacted).not.toContain('Student A Example');
    expect(redacted).not.toContain('Guardian A Example');
    expect(redacted).not.toContain('+15550100123');
    expect(redacted).toContain(token);
    expect(redacted).toContain('[GUARDIAN_COACH]');
    expect(redacted).toContain('[REDACTED_PHONE]');
  });

  it('maintains tamper-evident cryptographic hash chain across all audit events', () => {
    const logs = vault.getAuditLogs();
    expect(logs.length).toBeGreaterThan(1);
    expect(vault.verifyAuditTrailIntegrity()).toBe(true);

    const status = vault.getStatus();
    expect(status.vaultInitialized).toBe(true);
    expect(status.auditTrailIntegrity).toBe('intact');
    expect(status.complianceStandards).toContain('Egyptian Data Protection Law No. 151/2020');
  });
});
