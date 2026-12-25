'use client';

import React from 'react';

interface TimeRangeTextProps {
  start: string;
  end: string;
  className?: string;
}

/** Keep `17:00 – 01:00` left-to-right so Arabic RTL does not reverse the range. */
export default function TimeRangeText({ start, end, className }: TimeRangeTextProps) {
  return (
    <span dir="ltr" className={`inline-block font-sans ${className || ''}`.trim()}>
      {start} – {end}
    </span>
  );
}
