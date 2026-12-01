import type { Identity, ReceptionMeasurement } from './domain';
export function receiptField(key: string) {
  return key === 'reception_temperature' ? 'temperature' : key;
}
export function measurementUnit(rule: ReceptionMeasurement) {
  return rule.unit ?? (rule.key === 'ph' ? 'pH' : rule.key === 'reception_temperature' ? '°C' : '');
}
export function receiptMeasurements(
  form: FormData,
  rules: ReceptionMeasurement[],
  identity: Identity,
  observedAt: string,
  hasPhoto: boolean,
): Record<string, unknown> & { measurements: Record<string, unknown>[] } {
  const readings: Record<string, number | string> = {};
  const measurements: Record<string, unknown>[] = [];
  for (const rule of rules) {
    const raw = String(form.get(receiptField(rule.key)) ?? '').trim();
    if (!raw) {
      if (rule.required) throw new Error('receptionMeasurementRequired');
      continue;
    }
    const value = rule.response_type === 'text' ? raw : Number(raw);
    if (
      typeof value === 'number' &&
      (!Number.isFinite(value) ||
        (rule.min_plausible !== undefined && value < rule.min_plausible) ||
        (rule.max_plausible !== undefined && value > rule.max_plausible))
    )
      throw new Error('implausibleMeasurement');
    const equipmentId = String(form.get('equipment:' + rule.key) ?? '');
    if (rule.equipment_required && !equipmentId) throw new Error('equipmentRequired');
    const unit = String(form.get('unit:' + rule.key) ?? measurementUnit(rule));
    readings[rule.key] = value;
    measurements.push({
      key: rule.key,
      value,
      unit,
      observed_at: observedAt,
      user_id: identity.id,
      equipment_id: equipmentId || undefined,
      image: hasPhoto ? 'receipt_photo' : undefined,
    });
  }
  return { ...readings, measurements };
}

export interface ReceptionIssue {
  /** A reading key (ph, reception_temperature), or appearance, odour, container_condition, pasteurization, not_measured. */
  key: string;
  /** For not_measured: which reading is missing. */
  measurement?: string;
  value?: number;
  min?: number;
  max?: number;
}

/**
 * Everything about a whey delivery that is outside the approved procedure's limits.
 * One rule, used by the decision suggestion, the shared testing-file checks and the review flag,
 * so what the screen says and what is enforced can never disagree.
 */
export function receptionIssues(facts: Record<string, unknown>, rules: ReceptionMeasurement[]): ReceptionIssue[] {
  const issues: ReceptionIssue[] = [];
  for (const rule of rules) {
    const value = facts[rule.key];
    if (typeof value !== 'number' || !Number.isFinite(value)) {
      if (rule.required) issues.push({ key: 'not_measured', measurement: rule.key });
      continue;
    }
    if ((rule.min !== undefined && value < rule.min) || (rule.max !== undefined && value > rule.max))
      issues.push({ key: rule.key, value, min: rule.min, max: rule.max });
  }
  for (const key of ['appearance', 'odour']) if (facts[key] === 'abnormal') issues.push({ key });
  if (facts.container_condition === 'damaged') issues.push({ key: 'container_condition' });
  const declarations = facts.declarations as { pasteurized?: unknown } | undefined;
  if (declarations && 'pasteurized' in declarations && declarations.pasteurized !== true)
    issues.push({ key: 'pasteurization' });
  return issues;
}

/** Hours since the whey was made, and whether that is past the procedure's limit (PRD FR-WHY-12: always blocking). */
export function wheyAge(generationAt: string | undefined, maxAgeHours: number, now = Date.now()) {
  if (!generationAt || !maxAgeHours) return { hours: undefined, tooOld: false };
  const hours = (now - Date.parse(generationAt)) / 3600000;
  return { hours: Math.round(hours), tooOld: hours >= maxAgeHours };
}
