import { matchUserSymbolProfile } from './user-symbol-profile.js';

// A shared numerical decision for all three surfaces. The caller still owns
// targeting, orientation, decimal syntax and whether a group is plausible.
export function readNumericGlyph(paths, {
  predictDigit, userProfile, physScale = 1, decimal = false, mixed = false, onTentative = null
}) {
  if (!paths.length || paths.length > 3 || paths.some(p => p.length < 2)) return null;
  const last = paths.at(-1);
  let personal;
  if (userProfile?.symbols && Object.keys(userProfile.symbols).some(id => id.startsWith('digit_'))) {
    personal = matchUserSymbolProfile(last, paths.slice(0, -1).map(points => ({ points })), userProfile, {
      allowGreek: false, allowMath: false, allowNumbers: true, requiredStrokeCount: paths.length,
      physScale, singleStrokeThreshold: 0.16, multiStrokeThreshold: 0.18, ambiguityMargin: 0.012
    });
    if (personal?.ambiguous) return null;
    // Replace means exclusively this person's samples. Add is learned by
    // the network and never pre-empts another class via a template match.
    if (personal && userProfile.symbols[personal.id]?.mode === 'replace') return personal.symbol;
  }
  const match = predictDigit?.(paths, userProfile);
  if (!match || !/^[0-9]$/.test(match.symbol) ||
      userProfile?.symbols?.['digit_' + match.symbol]?.mode === 'replace') return null;
  // Agreement with the user's samples may lower the acceptance threshold,
  // but cannot change the digit selected by the network.
  const minimum = mixed ? 0.999 : personal?.symbol === match.symbol ? 0.7 :
    paths.length > 1 ? 0.999 : decimal ? 0.98 : 0.994;
  if (match.confidence >= minimum) return match.symbol;
  // Only an explicit CAD preview can offer a near miss for manual selection.
  if (!onTentative || mixed || personal || paths.length !== 1 ||
      !(match.confidence >= (decimal ? 0.96 : 0.98))) return null;
  onTentative();
  return match.symbol;
}
