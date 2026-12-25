export type AccountResource = { row: string | number; windowId?: string | null };

/** Main-process reservations are acquired synchronously before any side effect. */
export class AccountLocks {
  private owners = new Map<string, Map<string, AccountResource>>();
  private countries = new Map<string, string>();

  busy(country: string, row: string | number, windowId?: string | null, except?: string) {
    for (const [owner, resources] of this.owners) {
      if (owner === except) continue;
      for (const resource of resources.values()) {
        if (this.countries.get(owner) === country && String(resource.row) === String(row) ||
            windowId && resource.windowId === windowId) return true;
      }
    }
    return false;
  }

  acquire(owner: string, country: string, resources: AccountResource[]) {
    if (!resources.length || new Set(resources.map(r => String(r.row))).size !== resources.length) throw new Error('账号任务不能为空或重复');
    if (resources.some(r => this.busy(country, r.row, r.windowId, owner))) throw new Error('该账号或绑定窗口正在执行任务，请等待该账号完成');
    const windows=resources.map(r=>r.windowId).filter(Boolean);
    if(new Set(windows).size!==windows.length) throw new Error('不同账号绑定了同一窗口，不能并行操作');
    this.countries.set(owner,country);
    this.owners.set(owner,new Map(resources.map(r=>[String(r.row),{...r}])));
  }

  bind(owner: string, row: string | number, windowId: string) {
    const resources=this.owners.get(owner), resource=resources?.get(String(row)), country=this.countries.get(owner);
    if(!resource||!country) throw new Error('账号任务已结束或归属不匹配');
    if(this.busy(country,row,windowId,owner)||[...resources!.values()].some(r=>String(r.row)!==String(row)&&r.windowId===windowId)) throw new Error('绑定窗口已被另一账号任务占用');
    resource.windowId=windowId;
  }

  owns(owner: string, row: string | number) { return this.owners.get(owner)?.has(String(row)) ?? false; }
  release(owner: string, row?: string | number) {
    if(row!==undefined) this.owners.get(owner)?.delete(String(row));
    if(row===undefined||!this.owners.get(owner)?.size){this.owners.delete(owner);this.countries.delete(owner);}
  }
  exclusions() {
    return { accounts:[...this.owners].flatMap(([owner,rows])=>[...rows.values()].map(r=>`${this.countries.get(owner)}:${r.row}`)),
      windows:[...this.owners.values()].flatMap(rows=>[...rows.values()].map(r=>r.windowId).filter((id):id is string=>!!id)) };
  }
}
