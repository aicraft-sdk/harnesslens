/**
 * The `shield` check pack: detects static signals that a repo has adopted
 * SHIELD runtime policy enforcement. Opt-in (not part of the CLI default),
 * enable it with `"packs": { "core": true, "shield": true }` in
 * `.harnesslens.json`. Scores land in their own `runtime-governance`
 * dimension, additive to and never mixed into the 6 core dimensions.
 */

import { definePack } from '../../define.js';
import type { Check, CheckPack, DimensionInfo } from '../../types.js';
import { SHIELD_DIMENSION_ID, shieldChecks } from './checks.js';

export const SHIELD_DIMENSION: DimensionInfo = { id: SHIELD_DIMENSION_ID, title: 'Runtime Governance (SHIELD)' };

export const shieldPack: CheckPack = definePack({
  id: 'shield',
  checks: shieldChecks,
  dimensions: [SHIELD_DIMENSION],
});

export const SHIELD_CHECKS: Check[] = shieldPack.checks;

export { SHIELD_DIMENSION_ID, declaredPolicies, readPolicyFrontmatter, shieldChecks } from './checks.js';
