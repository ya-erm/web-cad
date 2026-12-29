import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { expect, it } from 'vitest';
import { Answer } from './Answer';

const render=(text:string)=>renderToStaticMarkup(createElement(Answer,{text}));

it('links only standalone HTTPS sources and keeps the original line breaks',()=>{
  const html=render('Размеры\nhttps://example.org/a?b=12&c=13\nhttps://example.org/d\nКонец');
  expect(html.match(/<a /g)).toHaveLength(2);
  expect(html).toContain('href="https://example.org/a?b=12&amp;c=13"');
  expect(html).toContain('target="_blank" rel="noopener noreferrer"');
  expect(html).toContain('</a>\nКонец');
});

it('keeps markup, credentials, malformed and non-HTTPS links inert',()=>{
  const html=render('<img src=x>\njavascript:foo\nhttp://example.org\nhttps://user:pwd@example.org\nhttps://[\nSee https://example.org');
  expect(html).not.toContain('<a ');
  expect(html).not.toContain('<img');
});
