import type { IdentityVaultRecord } from '@hex-aim/types';
import { getStudentRegistry, type StudentRegistry } from './StudentRegistry.js';

/**
 * ADR-002 / ADR-006 Identity Vault facade.
 *
 * Holds no names of its own. Every lookup reads the private student registry
 * (`STUDENT_REGISTRY_JSON` or `STUDENT_REGISTRY_PATH`), so the repository never
 * contains a child's name. Erasure (GDPR Art. 17) is a change to the private registry file,
 * not a code path: remove or pseudonymise the entry there and this facade follows.
 */
export class StudentIdentityVault {
  private static instance: StudentIdentityVault;

  private constructor(private readonly registry: () => StudentRegistry = getStudentRegistry) {}

  public static getInstance(): StudentIdentityVault {
    if (!StudentIdentityVault.instance) {
      StudentIdentityVault.instance = new StudentIdentityVault();
    }
    return StudentIdentityVault.instance;
  }

  /**
   * Resolves an opaque ID or a display name to the opaque student ID.
   * Empty input resolves to the configured default student. Unknown input throws
   * `UnknownStudentError` rather than inventing an ID.
   */
  public resolveStudentUid(aliasOrUid: string): string {
    return this.registry().resolve(aliasOrUid);
  }

  /** Retrieves the PII identity record for presentation egress, or null when the ID is unknown. */
  public getIdentity(studentUid: string): IdentityVaultRecord | null {
    const reg = this.registry();
    if (!reg.has(studentUid)) return null;
    const entry = reg.get(studentUid);
    return {
      studentUid,
      firstName: entry.displayName,
      lastName: '',
      displayName: entry.displayName,
      guardianIds: reg.guardianIds(studentUid),
      preferredParentTitle: reg.parentTitle(studentUid),
      status: 'active',
    };
  }
}
