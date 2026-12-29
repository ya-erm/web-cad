export function Status({text}:{text:string}) {
  return <div className="ai-status" role="status">
    {text.replace(/…$/, '')}
    <span aria-hidden="true"><i/><i/><i/></span>
  </div>;
}
