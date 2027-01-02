/**
 * A short code the user compares with another screen, at the largest step of the type scale and with even digits. A
 * screen reader reads it digit by digit.
 */
function MatchCode({ code }: { code: string }) {
  return (
    <p data-slot="match-code" className="font-mono text-title font-semibold tabular-nums">
      <span aria-hidden>{code}</span>
      <span className="sr-only">{[...code].join(" ")}</span>
    </p>
  )
}

export { MatchCode }
