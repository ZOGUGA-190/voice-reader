const STOP = new Set(
  `a about above after again against all am an and any are as at be because been before being below between both but by can
  could did do does doing down during each few for from further had has have having he her here hers herself him himself his
  how i if in into is it its itself just me more most my myself no nor not now of off on once only or other our ours ourselves
  out over own same she should so some such than that the their theirs them themselves then there these they this those through
  to too under until up very was we were what when where which while who whom why will with would you your yours yourself
  yourselves also may might must shall us one two three get got use used using via per however thus therefore within without
  tell say said does doing document paper text page`.split(/\s+/),
);

/** Very small English stemmer: good enough to match "batteries"/"battery", "reading"/"read". */
export function stem(w: string): string {
  if (w.length <= 3) return w;
  return w
    .replace(/(ies|ied)$/, 'y')
    .replace(/(sses)$/, 'ss')
    .replace(/([^s])s$/, '$1')
    .replace(/(ing|edly|ed|ly|ment|ness|ation|ations|ers|er)$/, '')
    .replace(/(.)\1$/, '$1');
}

export function terms(text: string): string[] {
  return (text.toLowerCase().match(/[a-z0-9À-￿]+/g) ?? [])
    .filter((w) => !STOP.has(w) && (w.length > 1 || /\d/.test(w)))
    .map(stem)
    .filter((w) => w.length > 1 || /\d/.test(w));
}
