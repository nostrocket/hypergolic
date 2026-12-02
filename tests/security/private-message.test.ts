import assert from 'node:assert/strict';
import {test} from 'node:test';
import {isConversationText} from '../../src/security/private-message.ts';

test('bounded notes with topic and optional display name and group messages qualify for private review',()=>{
  const valid=(kind:number, tags:string[][], content='hello') => isConversationText({kind,tags,content,created_at:100});
  assert.ok(valid(1,[]));
  assert.ok(valid(1,[['t','room-chat'],['n','Desk phone']]));
  assert.ok(valid(9,[['h','group-id'],['t','chat']]));
  assert.ok(valid(1,[],'💬'.repeat(1024)));
  assert.equal(valid(1,[],'💬'.repeat(1025)),false);
  for (const [kind,tags] of [
    [9,[]], [9,[['h','a'],['h','b']]], [1,[['h','a']]], [1,[['t','topic','extra']]],
    [1,[['n','one'],['n','two']]], [1,[['n','  ']]], [1,[['n','one\u202Etwo']]],
    [1,[['p','recipient']]], [1,[['e','reply']]], [1,[['expiration','100']]],
    [1,[['client','app']]], [1,Array.from({length:17},()=>['t','topic'])], [10312,[]]
  ] as [number,string[][]][]) assert.equal(valid(kind,tags),false);
});
