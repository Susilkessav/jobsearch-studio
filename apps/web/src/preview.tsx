// A PDF or screenshot shown inside Studio, under the link that asks for it: never a new tab.
import React, {useState} from 'react';

export function Preview({src, label, image = false, open: start = false}: {src: string; label: string; image?: boolean; open?: boolean}) {
  const [open, setOpen] = useState(start);
  return <span className="preview">
    <button type="button" className="text-button" aria-expanded={open} onClick={() => setOpen(!open)}>{open ? `Hide ${label}` : `View ${label}`}</button>
    {open && (image ? <img className="preview-body" src={src} alt={label}/> : <iframe className="preview-body" title={label} src={`${src}${src.includes('#') ? '' : '#view=FitH&toolbar=0'}`}/>)}
  </span>;
}
