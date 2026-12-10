/** The Quad mark: four meeting on the lawn. */
export function QuadMark({ size = 24 }: { size?: number }) {
  return (
    <svg width={size} height={size} viewBox="0 0 64 64" aria-hidden>
      <rect width="64" height="64" rx="16" fill="#3d6a4e" />
      <circle cx="23" cy="23" r="6.5" fill="#f6f4ee" />
      <circle cx="41" cy="23" r="6.5" fill="#f6f4ee" opacity="0.75" />
      <circle cx="23" cy="41" r="6.5" fill="#f6f4ee" opacity="0.75" />
      <circle cx="41" cy="41" r="6.5" fill="#d9a03f" />
    </svg>
  )
}
