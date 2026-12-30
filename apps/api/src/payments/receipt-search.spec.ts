import { describe, expect, it } from 'vitest';
import { parseReceiptSearch, canFindReceipts } from './receipt-search.js';
import { rbacRolloutFromList } from '../authorization/rbac-rollout.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';

const id='00000000-0000-4000-8000-000000000001';
describe('receipt search boundary',()=>{
  it('admits a complete number or one member with a bounded cursor, never date or partial numbers',()=>{
    expect(parseReceiptSearch({number:'100'})).toEqual({number:'100',memberId:null,before:null});
    expect(parseReceiptSearch({memberId:id,before:'101'})).toEqual({number:null,memberId:id,before:'101'});
    for(const input of [{},{number:'10'},{number:'2026-12-30'},{number:'0100'},{number:'100',memberId:id},{number:'100',before:'101'},{date:'2026-12-30'},{memberId:id,collector:id}]) {
      expect(()=>parseReceiptSearch(input)).toThrow();
    }
  });
  it('does not confuse member access or cash collection with permission to search past receipts',()=>{
    const rollout=rbacRolloutFromList('*');
    const base: CustomerScope={organizationId:id,role:'custom',siteIds:[id],organizationStatus:'active',permissions:new Set(['members.read','payments.collect'])};
    expect(canFindReceipts(base,rollout)).toBe(false);
    expect(canFindReceipts({...base,permissions:new Set(['receipts.find'])},rollout)).toBe(true);
    expect(canFindReceipts({...base,permissions:new Set(['payments.read','periods.read'])},rollout)).toBe(true);
    expect(canFindReceipts({...base,role:'manager'},rollout)).toBe(true);
    expect(canFindReceipts({...base,role:'owner'},rollout)).toBe(true);
  });
});
