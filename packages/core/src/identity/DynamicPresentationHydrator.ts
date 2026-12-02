import { SettingsManager } from '../settings/SettingsManager.js';
import { StudentIdentityVault } from './StudentIdentityVault.js';
import { cairoTodayIso, getStudentRegistry, UnknownStudentError } from './StudentRegistry.js';

export interface HydratedEgressArtifact {
  internalUid: string;
  egressFilename: string;
  egressTitle: string;
  egressCaption: string;
  displayName: string;
  parentSalutation: string;
}

/** Resolves a student's identity and year group for egress. Throws on an unknown ID (fail loudly). */
function resolveEgressIdentity(studentUid: string, isoDate: string) {
  const identity = StudentIdentityVault.getInstance().getIdentity(studentUid);
  if (!identity) throw new UnknownStudentError(studentUid);
  // Year group comes from the dated enrolment; the settings default applies only when no enrolment covers the date.
  const yearGroup =
    getStudentRegistry().enrolmentOn(studentUid, isoDate)?.yearGroup ??
    SettingsManager.getInstance().get<string>('curriculum.default_year_group', 'Y4');
  return { identity, yearGroup };
}

/**
 * ADR-002 Presentation Egress Hydrator:
 * Dynamically binds customer-facing student names and personalized parental titles
 * ONLY at delivery egress time. The internal processing engine remains 100% anonymous.
 */
export class DynamicPresentationHydrator {
  /**
   * Hydrates a Student Sprint Pack for Telegram/WhatsApp/Console delivery.
   */
  public static hydrateSprintEgress(
    studentUid: string,
    subjectTitle: string,
    week: number,
    extension = 'pdf',
    isoDate: string = cairoTodayIso()
  ): HydratedEgressArtifact {
    const { identity, yearGroup } = resolveEgressIdentity(studentUid, isoDate);
    const displayName = identity.displayName;
    const parentTitle = identity.preferredParentTitle;

    const safeSubject = subjectTitle.replace(/\s+/g, '_');
    const egressFilename = `${displayName}_${safeSubject}_${yearGroup}_Sprint_W${week}.${extension}`;
    const egressTitle = `${displayName}'s 4-Page ${subjectTitle} Learning Sprint (Week ${week})`;
    const egressCaption = `📄 <b>${displayName}'s ${subjectTitle} Sprint Pack</b>\n🎯 Week ${week} • Targeted Practice & Visual Scaffolds`;

    return {
      internalUid: identity?.studentUid || studentUid,
      egressFilename,
      egressTitle,
      egressCaption,
      displayName,
      parentSalutation: parentTitle,
    };
  }

  /**
   * Hydrates a Parent Socratic Coaching Guide for delivery.
   */
  public static hydrateGuideEgress(
    studentUid: string,
    subjectTitle: string,
    week: number,
    extension = 'pdf',
    isoDate: string = cairoTodayIso()
  ): HydratedEgressArtifact {
    const { identity } = resolveEgressIdentity(studentUid, isoDate);
    const displayName = identity.displayName;
    const parentTitle = identity.preferredParentTitle;

    const safeSubject = subjectTitle.replace(/\s+/g, '_');
    const egressFilename = `${parentTitle}s_${displayName}_${safeSubject}_Socratic_Guide_W${week}.${extension}`;
    const egressTitle = `${parentTitle}'s Socratic Coaching Guide for ${displayName}`;
    const egressCaption = `🧭 <b>${parentTitle}'s Socratic Guide for ${displayName}</b>\n🎯 ${subjectTitle} Week ${week} • Verbal Cues & What NOT to Say`;

    return {
      internalUid: identity?.studentUid || studentUid,
      egressFilename,
      egressTitle,
      egressCaption,
      displayName,
      parentSalutation: parentTitle,
    };
  }
}
