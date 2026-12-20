export function LocalPagination() {
  return (
    <div
      style={{
        borderRadius: '29px',
        gap: '16px',
        padding: '8px 20px',
        backgroundColor: '#FFFFFF',
        opacity: 1,
        width: 'fit-content',
        height: 'fit-content',
        boxSizing: 'border-box',
        display: 'flex',
        flexDirection: 'row',
      }}
    >
      <span
        style={{
          fontSize: '32px',
          lineHeight: '42px',
          color: '#000000',
          opacity: 1,
          width: 'fit-content',
          height: 'fit-content',
          whiteSpace: 'pre-wrap',
          boxSizing: 'border-box',
        }}
      >
        {'1'}
      </span>
      <div
        style={{
          borderRadius: '21px',
          gap: '0px',
          padding: '0px 11px',
          backgroundColor: '#D8EBBD',
          opacity: 1,
          width: 'fit-content',
          height: 'fit-content',
          boxSizing: 'border-box',
          display: 'flex',
        }}
      >
        <span
          style={{
            fontSize: '32px',
            lineHeight: '42px',
            color: '#000000',
            opacity: 1,
            width: 'fit-content',
            height: 'fit-content',
            whiteSpace: 'pre-wrap',
            boxSizing: 'border-box',
          }}
        >
          {'2'}
        </span>
      </div>
      <span
        style={{
          fontSize: '32px',
          lineHeight: '42px',
          color: '#000000',
          opacity: 1,
          width: 'fit-content',
          height: 'fit-content',
          whiteSpace: 'pre-wrap',
          boxSizing: 'border-box',
        }}
      >
        {'3'}
      </span>
    </div>
  )
}
