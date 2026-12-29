// Convenzione interna: radianti. Le unità cambiano solo all'interfaccia.
export function normalizeAngleUnit(unit) {
  return unit === 'gon' ? 'gon' : 'deg';
}

export function angleSuffix(unit) {
  return unit === 'gon' ? ' gon' : '°';
}

export function fromRadians(rad, unit) {
  return rad * (unit === 'gon' ? 200 : 180) / Math.PI;
}

export function toRadians(value, unit) {
  return value * Math.PI / (unit === 'gon' ? 200 : 180);
}

export function angleBadge(rad, unit, signed = false) {
  const turn = unit === 'gon' ? 400 : 360;
  const rounded = Math.round(fromRadians(rad, unit));
  const value = signed ? rounded : ((rounded % turn) + turn) % turn;
  return (signed && value > 0 ? '+' : '') + value + angleSuffix(unit);
}
