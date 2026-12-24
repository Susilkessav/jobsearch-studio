// Network chunks do not line up with events; keep incomplete frames until the next chunk arrives.
function studioEventFrames(receive) {
  let buffer = '';
  return chunk => {
    buffer = (buffer + chunk).replace(/\r\n/g, '\n');
    let end;
    while ((end = buffer.indexOf('\n\n')) >= 0) {
      const frame = buffer.slice(0, end); buffer = buffer.slice(end + 2);
      const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
      if (!data) continue;
      try { receive(JSON.parse(data)); } catch { /* An invalid event must not discard later frames. */ }
    }
  };
}
