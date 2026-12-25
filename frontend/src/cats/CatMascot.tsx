type CatIconProps = {
  size?: number;
  className?: string;
};

// Small round cat head used in compact places (theme switcher, header, rail).
export function CatFace({ size = 20, className }: CatIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 32 32"
      fill="none"
      aria-hidden="true"
      focusable="false"
    >
      <path
        d="M6.9 15.6 7.2 6.3 13.6 10.2Z"
        fill="#fff6ee"
        stroke="#5a3e47"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path
        d="M25.1 15.6 24.8 6.3 18.4 10.2Z"
        fill="#fff6ee"
        stroke="#5a3e47"
        strokeWidth="1.8"
        strokeLinejoin="round"
      />
      <path d="M8.5 11.5 8.6 8.4 11.2 10.2Z" fill="#ffb7cc" />
      <path d="M23.5 11.5 23.4 8.4 20.8 10.2Z" fill="#ffb7cc" />
      <ellipse cx="16" cy="18.5" rx="10.6" ry="8.8" fill="#fff6ee" stroke="#5a3e47" strokeWidth="1.8" />
      <path
        d="M13.2 10.8c0 .9.3 1.4.7 1.8M16 10.4v2.1M18.8 10.8c0 .9-.3 1.4-.7 1.8"
        stroke="#f2b38f"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <circle cx="12" cy="18" r="1.55" fill="#4b3340" />
      <circle cx="20" cy="18" r="1.55" fill="#4b3340" />
      <circle cx="11.5" cy="17.4" r=".55" fill="#fff" />
      <circle cx="19.5" cy="17.4" r=".55" fill="#fff" />
      <ellipse cx="9.4" cy="20.7" rx="1.9" ry="1.1" fill="#ffb3c7" opacity=".85" />
      <ellipse cx="22.6" cy="20.7" rx="1.9" ry="1.1" fill="#ffb3c7" opacity=".85" />
      <path
        d="M15.2 19.7h1.6c.3 0 .5.4.3.6l-.8.8a.4.4 0 0 1-.6 0l-.8-.8c-.2-.2 0-.6.3-.6Z"
        fill="#ef8fab"
      />
      <path
        d="M16 21.1v.9m0 0c-.5.8-1.5.8-1.9.1M16 22c.5.8 1.5.8 1.9.1"
        stroke="#5a3e47"
        strokeWidth="1.1"
        strokeLinecap="round"
      />
      <path
        d="M4.4 18.2 1.7 17.6M4.6 20.8 2 21.5M27.6 18.2l2.7-.6M27.4 20.8l2.6.7"
        stroke="#5a3e47"
        strokeWidth="1"
        strokeLinecap="round"
        opacity=".65"
      />
    </svg>
  );
}

// Full sitting kitten mascot for the assistant welcome screen and settings preview.
export function CatMascot({ size = 140, className }: CatIconProps) {
  return (
    <svg
      className={className}
      width={size}
      height={size}
      viewBox="0 0 180 160"
      fill="none"
      role="img"
      aria-label="Милый котёнок в розовом платочке"
    >
      <path
        d="M28 30c1.4 4.6 2.6 5.8 7.2 7.2-4.6 1.4-5.8 2.6-7.2 7.2-1.4-4.6-2.6-5.8-7.2-7.2 4.6-1.4 5.8-2.6 7.2-7.2Z"
        fill="#ffd166"
        stroke="#5a3e47"
        strokeWidth="2.6"
        strokeLinejoin="round"
      />
      <path
        d="M153 48c.9 3 1.7 3.8 4.7 4.7-3 .9-3.8 1.7-4.7 4.7-.9-3-1.7-3.8-4.7-4.7 3-.9 3.8-1.7 4.7-4.7Z"
        fill="#ffb3c7"
        stroke="#5a3e47"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <circle cx="24" cy="80" r="3.2" fill="#ffb3c7" />
      <circle cx="160" cy="97" r="2.6" fill="#ffd166" />

      <g className="cat-mascot__tail">
        <path
          d="M122 128c20 10 39 0 38-19-1-13-16-17-21-6-2 5 2 9 7 8"
          stroke="#5a3e47"
          strokeWidth="16"
          strokeLinecap="round"
        />
        <path
          d="M122 128c20 10 39 0 38-19-1-13-16-17-21-6-2 5 2 9 7 8"
          stroke="#fff6ee"
          strokeWidth="10"
          strokeLinecap="round"
        />
      </g>

      <path
        d="M48 128c0-26 19-42 42-42s42 16 42 42c0 10-16 14-42 14s-42-4-42-14Z"
        fill="#fff6ee"
        stroke="#5a3e47"
        strokeWidth="3.6"
        strokeLinejoin="round"
      />
      <path
        d="M66 130c0-16 10-26 24-26s24 10 24 26c0 6-10 9-24 9s-24-3-24-9Z"
        fill="#ffe7d3"
      />

      <g>
        <path
          d="M62 112c-10-3-22-11-26-22"
          stroke="#5a3e47"
          strokeWidth="17"
          strokeLinecap="round"
        />
        <path
          d="M62 112c-10-3-22-11-26-22"
          stroke="#fff6ee"
          strokeWidth="10.5"
          strokeLinecap="round"
        />
        <ellipse cx="36" cy="89" rx="7" ry="6.5" fill="#ffd0de" stroke="#5a3e47" strokeWidth="3" />
        <circle cx="32" cy="85.5" r="1.6" fill="#f08fab" />
        <circle cx="37" cy="83.8" r="1.6" fill="#f08fab" />
        <circle cx="41.5" cy="86" r="1.6" fill="#f08fab" />
      </g>

      <ellipse cx="73" cy="139" rx="12" ry="7.5" fill="#fff6ee" stroke="#5a3e47" strokeWidth="3.4" />
      <path d="M69 139v3.6M76 139v3.6" stroke="#5a3e47" strokeWidth="2.2" strokeLinecap="round" />
      <ellipse cx="107" cy="139" rx="12" ry="7.5" fill="#fff6ee" stroke="#5a3e47" strokeWidth="3.4" />
      <path d="M103 139v3.6M110 139v3.6" stroke="#5a3e47" strokeWidth="2.2" strokeLinecap="round" />

      <path
        d="M55 42c-4-11-7-22-6-30 0-2 2-3 4-2 12 5 23 12 31 20"
        fill="#fff6ee"
        stroke="#5a3e47"
        strokeWidth="3.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path
        d="M125 42c4-11 7-22 6-30 0-2-2-3-4-2-12 5-23 12-31 20"
        fill="#fff6ee"
        stroke="#5a3e47"
        strokeWidth="3.8"
        strokeLinejoin="round"
        strokeLinecap="round"
      />
      <path d="M58 35c-2-6-3-12-3-17 8 4 15 8 20 13Z" fill="#ffb7cc" />
      <path d="M122 35c2-6 3-12 3-17-8 4-15 8-20 13Z" fill="#ffb7cc" />

      <ellipse cx="90" cy="63" rx="45" ry="39" fill="#fff6ee" stroke="#5a3e47" strokeWidth="3.8" />
      <path
        d="M83 28c0 5 1 8 3 11M90 26c0 5 0 9-1 12M97 28c0 5-1 8-3 11"
        stroke="#f3b28b"
        strokeWidth="4"
        strokeLinecap="round"
      />

      <g className="cat-mascot__eye">
        <ellipse cx="71" cy="61" rx="6.3" ry="8" fill="#4b3340" />
        <circle cx="68.8" cy="57.6" r="2.3" fill="#fff" />
        <circle cx="73.2" cy="64.4" r="1" fill="#fff" opacity=".85" />
      </g>
      <g className="cat-mascot__eye">
        <ellipse cx="109" cy="61" rx="6.3" ry="8" fill="#4b3340" />
        <circle cx="106.8" cy="57.6" r="2.3" fill="#fff" />
        <circle cx="111.2" cy="64.4" r="1" fill="#fff" opacity=".85" />
      </g>

      <ellipse cx="56.5" cy="75" rx="8" ry="4.6" fill="#ffadc4" opacity=".78" />
      <ellipse cx="123.5" cy="75" rx="8" ry="4.6" fill="#ffadc4" opacity=".78" />

      <path
        d="M86.2 71.8h7.6c1.3 0 2 1.5 1.1 2.5l-3 3.2c-.7.7-1.8.7-2.5 0l-3-3.2c-.9-1-.2-2.5 1.1-2.5Z"
        fill="#f08fab"
        stroke="#5a3e47"
        strokeWidth="2.4"
        strokeLinejoin="round"
      />
      <path
        d="M90 78.2v3.1m0 0c-1.8 3-5.2 2.9-6.4.5M90 81.3c1.8 3 5.2 2.9 6.4.5"
        stroke="#5a3e47"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <path
        d="M47 66 25 61M47 73 24 75M133 66l22-5M133 73l23 2"
        stroke="#5a3e47"
        strokeWidth="2.6"
        strokeLinecap="round"
        opacity=".7"
      />

      <path
        d="M66 97c14 7 34 7 48 0l-17 23c-4 3-10 3-14 0L66 97Z"
        fill="#ff9dbb"
        stroke="#5a3e47"
        strokeWidth="3.4"
        strokeLinejoin="round"
      />
      <circle cx="90" cy="101" r="4.2" fill="#ffd0de" stroke="#5a3e47" strokeWidth="2.6" />
    </svg>
  );
}
