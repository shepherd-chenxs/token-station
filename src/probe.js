/**
 * Availability verdict vocabulary.
 *
 * The catalog and the picker share these spellings; the probing itself now lives
 * with the lanes that own their models.
 *
 * @module src/probe.js
 */

/** Verdicts a measurement can carry, and how each maps to picker membership. */
export const STATE = {
  available: 'available',
  regionBlocked: 'region-blocked',
  unavailable: 'unavailable',
  throttled: 'throttled',
  unknown: 'unknown',
}
