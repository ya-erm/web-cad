// Keep replies as plain text. Only link standalone HTTPS source lines, with
// their actual destination visible and no editor referrer sent on navigation.
export function Answer({text}:{text:string}) {
  return text.split(/(^https:\/\/[^\s<>"\\]+$)/gm).map((part,i)=>{
    if (i%2===0 || !URL.canParse(part)) return part;
    const url=new URL(part);
    if (url.username || url.password) return part;
    return <a className="ai-source" key={i} href={url.href} target="_blank" rel="noopener noreferrer">{url.href}</a>;
  });
}
