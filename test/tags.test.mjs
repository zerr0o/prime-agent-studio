import test from 'node:test';
import assert from 'node:assert/strict';
import { editTags, projectTags, syncTags } from '../lib/tags.mjs';
import { cwdKey } from '../lib/store.mjs';
const projects = (cwd) => [{ cwd, syncId: 'shared', sessions: [{ id: 's1' }] }];

test('labels and colors validate; definition tombstones clear assignments without affecting pins', () => {
  const records = {}, p = projects('/studio');
  const edit = (body) => editTags(records, body, p);
  assert.throws(() => edit({kind: 'tag', label:' ', color:'#123abc'}), {status:400});
  assert.throws(() => edit({kind: 'tag', label:'Good', color:'red'}), {status:400});
  const id = edit({kind:'tag', label:' One ', color:'#123ABC'});
  const cat = edit({kind:'category', label:'One', color:'#123abc'});
  edit({kind:'session', id, sessionId:'s1', checked:true});
  edit({kind:'project', id:cat, cwd:'/studio'});
  edit({kind:'tag', id, label:'Two', color:'#123def'});
  const shown = structuredClone(p);
  const { tags, categories } = projectTags(records, shown);
  assert.deepEqual(tags, [{id, label:'Two', color:'#123def'}]);
  assert.equal(categories[0].id, cat);
  assert.deepEqual(shown[0].sessions[0].tags, [id]);
  assert.equal(shown[0].category, cat);
  for (const [kind, key] of [['category',cat], ['tag',id]]) edit({kind,id:key,deleted:true});
  assert.deepEqual(projectTags(records, p), {tags:[],categories:[]});
  assert.equal(p[0].category, undefined);
  assert.equal(p[0].sessions[0].tags, undefined);
  assert.throws(() => edit({kind:'project', id:cat, cwd:'/studio'}), {status:400});
});

test('peer merge remaps project ids, preserves independent edges and tombstones; excluded assignments stay local', () => {
  const a = projects('/a'), b = projects('/b');
  const A = {'tag:T':{at:2,label:'T',color:'#123abc'}, 'session:s1:T':{at:2}, 'session:outside:T':{at:2},
    [`project:${cwdKey('/a')}`]:{at:2,id:'C'}, [`project:${cwdKey('/hidden')}`]:{at:2,id:'C'}};
  const own = {};
  syncTags(A,a,own,[]);
  assert.equal(Object.keys(own.tagRecords).length,3);
  assert.ok(own.tagRecords['project:shared']);
  const B = {'session:s1:T':{at:2, deleted:true},'session:s1:Z':{at:3}};
  const other = {};
  assert.equal(syncTags(B,b,other,[own]),true);
  assert.deepEqual(B[`project:${cwdKey('/b')}`],{at:2,id:'C'});
  assert.equal(syncTags(A,a,own,[other]),true);
  assert.deepEqual(A['session:s1:T'], {at:2,deleted:true});
  assert.ok(A['session:s1:Z']);
  assert.equal(syncTags(A,a,own,[other]),false);
});
