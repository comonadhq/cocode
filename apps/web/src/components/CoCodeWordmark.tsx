import type { SVGProps } from "react";

export function CoCodeWordmark(props: SVGProps<SVGSVGElement>) {
  return (
    <svg {...props} viewBox="0 0 32 32" fill="none" xmlns="http://www.w3.org/2000/svg">
      <path
        d="M23 9A10 10 0 1 0 23 23"
        stroke="currentColor"
        strokeWidth="4"
        strokeLinecap="round"
      />
      <circle cx="18.5" cy="16" r="3" fill="currentColor" />
    </svg>
  );
}
