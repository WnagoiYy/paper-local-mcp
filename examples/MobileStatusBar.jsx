<div
  layerName="StatusBar"
  style={{
    display: 'flex',
    flexDirection: 'row',
    width: 390,
    padding: '12px 20px',
    gap: 226,
    boxSizing: 'border-box',
  }}
>
  <span layerName="Time" style={{ width: 56, fontSize: 15, lineHeight: '20px', color: '#172028' }}>
    9:41
  </span>
  <div layerName="Connectivity" style={{ display: 'flex', flexDirection: 'row', gap: 8 }}>
    <span
      layerName="Network"
      style={{ width: 24, fontSize: 13, lineHeight: '20px', color: '#172028' }}
    >
      5G
    </span>
    <span
      layerName="Battery"
      style={{ width: 36, fontSize: 13, lineHeight: '20px', color: '#172028' }}
    >
      85%
    </span>
  </div>
</div>;
