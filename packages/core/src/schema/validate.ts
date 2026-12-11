import Ajv from 'ajv/dist/2020.js';
import { REPORT_SCHEMA } from './report-schema.js';

const ajv = new Ajv({ strict: true, allErrors: true, allowUnionTypes: true });
const validator = ajv.compile(REPORT_SCHEMA);

export interface ValidationResult {
  valid: boolean;
  errors: string[];
}

export function validateReport(value: unknown): ValidationResult {
  const valid = validator(value);
  if (valid) return { valid: true, errors: [] };
  const errors = (validator.errors ?? []).map((e) => {
    const path = e.instancePath || '/';
    return `${path} ${e.message ?? 'invalid'}`.trim();
  });
  return { valid: false, errors };
}
