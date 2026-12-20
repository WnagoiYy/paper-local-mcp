export default function InlineText() {
  return (
    <span style={{ fontSize: '18px', lineHeight: '24px', opacity: 1, height: 'fit-content' }}>
      <span style={{ fontSize: '18px', lineHeight: '24px', color: '#48BCAF' }}>{'日出'}</span>{' '}
      <span style={{ fontSize: '18px', lineHeight: '24px', color: '#FFC572' }}>{'06:53 ·'}</span>{' '}
      <span
        style={{
          fontSize: '18px',
          lineHeight: '24px',
          color: '#FFC572',
          textDecoration: 'underline',
        }}
      >
        {'云海'}
      </span>
    </span>
  )
}
