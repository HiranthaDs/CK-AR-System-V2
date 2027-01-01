import { ConfirmDialog } from './TransactionDialog'
import { SearchSelect as Select } from './SearchSelect'
import { ProductionSuggestion } from './ProductionSuggestion'
import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Pencil, Plus } from 'lucide-react'
import { api } from '../lib/api'
import { useMaster } from '../lib/productionMaster'
import { Button, Card, Field, Input } from './UI'

const labels = {
  product_category:'Product category', product_type:'Product type', size:'Size (inches)',
  machine_category:'Machine category', machine_type:'Machine type', location:'Location', model:'Brand / Model'
}
type Kind = keyof typeof labels
type Option = {
  id:string; field:Kind; parent:string; label:string; active:boolean; production:boolean; conversion:boolean
  created_at:string; created_by:string|null
}
const path='/production-options'
export const keyOf=(s:string)=>s.trim().replace(/\s+/g,' ').toLowerCase()
export const useOptions=(company:string, enabled=true)=>useMaster<Option>(company,path,enabled)
const parentOf=(field:Kind)=>field==='machine_type'?'machine_category':field==='product_type'?'product_category':null
export function eligible(rows:Option[],category:string,kind:string,conversion:boolean){
  if (conversion ? keyOf(category)!=='conversions' : keyOf(category)!=='production'||keyOf(kind)!=='injection molding machine') return false
  return rows.some(o=>o.active && o.field==='machine_category' && keyOf(o.label)===keyOf(category)) &&
    rows.some(o=>o.active && o.field==='machine_type' && keyOf(o.parent)===keyOf(category) &&
      keyOf(o.label)===keyOf(kind) && (conversion?o.conversion:o.production))
}
type Scope={company:string;field:Kind;parent:string}
function OptionEditor({company,field,parent,initial='',record,close,done}:Scope & {
  initial?:string; record?:Option|undefined; close:()=>void; done:(label:string)=>void
}){
  const cache=useQueryClient()
  const [label,setLabel]=useState(record?.label??initial)
  const [production,setProduction]=useState(record?.production??false)
  const [conversion,setConversion]=useState(record?.conversion??(field==='machine_type' && keyOf(parent)==='conversions'))
  const [active,setActive]=useState(record?.active??true)
  const canRun=keyOf(parent)==='production'&&keyOf(label)==='injection molding machine'
  const canConvert=keyOf(parent)==='conversions'
  const save=useMutation({
    mutationFn:()=>api.post<{label:string}>(path,{option_id:record?.id,field,parent,label:label.trim().replace(/\s+/g,' '),active,production:canRun&&production,conversion:canConvert&&conversion}),
    onSuccess:async result=>{
      await cache.invalidateQueries({queryKey:['master',company,path]})
      done(result.label)
    }
  })
  return <fieldset style={{minWidth:0,display:'grid',gap:10,border:'1px solid var(--border, #ccd5df)',borderRadius:10}}
    disabled={save.isPending} onKeyDown={e=>{if(e.key==='Enter' && e.target instanceof HTMLInputElement)e.preventDefault()}}>
    <legend>{record?'Edit':'Add new'} {labels[field].toLowerCase()} {parent && ' · '+parent}</legend>
    <Field label="Option name"><Input autoFocus disabled={field==='machine_category'} maxLength={100} value={label} onChange={e=>setLabel(e.target.value)} /></Field>
    {field==='machine_type' && <div className="toolbar">
      <label><input type="checkbox" disabled={!canRun} checked={canRun&&production} onChange={e=>setProduction(e.target.checked)} /> Production</label>
      <label><input type="checkbox" disabled={!canConvert} checked={canConvert&&conversion} onChange={e=>setConversion(e.target.checked)} /> Conversion</label>
      {!canRun&&!canConvert&&<small>Only Production injection molding machines and Conversions machines can be posted.</small>}
    </div>}
    {record && <label><input type="checkbox" checked={active} onChange={e=>setActive(e.target.checked)} /> Active</label>}
    {save.error && <span role="alert" className="field__error">{save.error.message}</span>}
    <div className="toolbar">
      <Button type="button" size="small" disabled={!label.trim()} loading={save.isPending} onClick={()=>save.mutate()}>{record?'Save changes':'Save & use'}</Button>
      <Button type="button" size="small" variant="ghost" onClick={close}>Cancel</Button>
    </div>
  </fieldset>
}

// Display order only. The company's active options determine what is selectable.
export const productTabs = ['Frame Stand', 'Head Clip', 'Hanger Clip']
const preferred = [
  'Production', 'Conversions', 'Injection Molding Machine', 'Packing Machine', 'Assembly Machine',
  'Crusher Machine', 'Grinder Machine', 'Shredder Machine', 'Mixer Machine',
  'Dryer / Hopper Dryer Machine', 'Pelletizer Machine', 'Other',
  ...productTabs, 'Double Side Stand', 'Single Side Stand', 'Multi Side Stand', 'Arrow Head Stand',
  'Head Clip Large', 'Head Clip Small', 'Arrow Head',
  'Crocodile Clip Large', 'Crocodile Clip Small', 'Normal Hanger Clip',
].map(keyOf)
function rank(label:string) {
  const index = preferred.indexOf(keyOf(label))
  return index < 0 ? preferred.length : index
}

type ChoiceProps = {
  company: string
  field: Kind
  parent?: string
  value: string
  change: (value: string) => void
  error?: string | undefined
}

export function MasterChoice({field, parent='', value, change, company, error}: ChoiceProps) {
  const options=useOptions(company)
  const cache=useQueryClient()
  const [manual,setManual]=useState(false)
  const [remove,setRemove] = useState('')
  const [removeError, setRemoveError] = useState('')
  const label=labels[field]
  const all=options.data?.filter(o=>o.field===field && keyOf(o.parent)===keyOf(parent)) ?? []
  const entries=all.filter(o=>o.active && (field!=='machine_category'||['production','conversions'].includes(keyOf(o.label))))
  entries.sort((a,b)=>rank(a.label)-rank(b.label) || a.label.localeCompare(b.label,undefined,{numeric:true}))
  const match = entries.find(o=>keyOf(o.label)===keyOf(value))
  const dependency=parentOf(field)
  const parentOption=options.data?.find(o=>o.active && o.field===dependency && keyOf(o.label)===keyOf(parent))
  const removeOption = (value: string) => {
    const row = entries.find(o => o.label === value)
    if (!row?.created_by || (field === 'machine_type' && ['washing machine', 'dryer machine', 'hopper dryer machine'].includes(keyOf(value)))) return
    return async () => {
      await api.post(path, { option_id: row.id, field, parent: row.parent, label: row.label, active: false,
        production: row.production, conversion: row.conversion })
      await cache.invalidateQueries({queryKey:['master',company,path]})
    }
  }
  async function removeLocation(location: string) {
    setRemove('')
    setRemoveError('')
    try { await removeOption(location)?.(); change('') }
    catch (error) { setRemoveError(error instanceof Error ? error.message : 'Could not remove location.') }
  }
  const create=async (next:string)=>{
    if(dependency && !parentOption) throw new Error('Choose an active category first.')
    if(all.some(o=>!o.active && keyOf(o.label)===keyOf(next)))
      throw new Error('Inactive option. Reactivate it in Master Settings.')
    const result=await api.post<{label:string}>(path,{
      field, parent:parentOption?.label ?? '', label:next, active:true,
      production:field==='machine_type' && keyOf(parent)==='production' && keyOf(next)==='injection molding machine',
      conversion:field==='machine_type' && keyOf(parent)==='conversions',
    })
    await cache.invalidateQueries({queryKey:['master',company,path]})
    return result.label
  }
  if(field==='machine_category'||field==='location'){
    return <div className="mo-choice">
      <Field label={label} required error={error??options.error?.message}>
        <Select required disabled={options.isLoading} value={manual?'__manual__':match?.label??value}
          onChange={event=>{
            const typing=event.target.value==='__manual__'
            setManual(typing)
            change(typing?'':event.target.value)
          }}>
          <option value="">Select {label.toLowerCase()}</option>
          {!manual&&value&&!match&&<option>{value}</option>}
          {entries.map(o=><option key={o.id}>{o.label}</option>)}
          {field==='location'&&<option value="__manual__">Manual</option>}
        </Select>
      </Field>
      {field === 'location' && !manual && match && removeOption(match.label) && (
        <Button type="button" variant="ghost" size="small" onClick={() => setRemove(match.label)}>Remove {match.label}</Button>
      )}
      <ConfirmDialog open={!!remove} title="Remove location?" message={'Remove '+remove+' from locations? Existing records keep their values.'} confirmLabel="Remove" destructive onCancel={()=>setRemove('')} onConfirm={()=>void removeLocation(remove)}/>
      {removeError && <small role="alert">{removeError}</small>}
      {manual&&<Field label="Enter location" required>
        <Input required maxLength={100} value={value} onChange={e=>change(e.target.value)}/>
      </Field>}
    </div>
  }
  return <ProductionSuggestion label={label} required={field!=='model'} numeric={field==='size'}
    choices={entries.map(o=>o.label)} value={match?.label??value} change={change} error={error??options.error?.message}
    disabled={options.isLoading || (!!dependency&&!parent.trim())} create={create} removeOption={removeOption}
    hint={dependency && parent ? 'Options for '+parent : undefined}/>
}

export function MasterSettings({company,write}:{company:string;write:boolean}){
  const options=useOptions(company)
  const [field,setField]=useState<Kind>('product_category')
  const [parent,setParent]=useState('')
  const [search,setSearch]=useState('')
  const [editor,setEditor]=useState<Option|'new'|null>(null)
  const dependency=parentOf(field)
  const rows=options.data??[]
  const filtered=rows.filter(o=>o.field===field && (!parent||keyOf(o.parent)===keyOf(parent)) &&
    keyOf(o.label+' '+o.parent).includes(keyOf(search))).sort((a,b)=>a.label.localeCompare(b.label,undefined,{numeric:true}))
  return <Card>
    <h3>Master Settings</h3>
    <p>Manage choices for this company. Inactive choices stay on existing records. Disabling a machine category or type also stops new postings for those machines.</p>
    <div className="toolbar">
      <Select aria-label="Option group" value={field} onChange={e=>{setField(e.target.value as Kind);setEditor(null);setParent('');setSearch('')}}>
        {Object.entries(labels).map(([k,v])=><option key={k} value={k}>{v}</option>)}
      </Select>
      {dependency && <Select aria-label="Parent category" value={parent} onChange={e=>{setParent(e.target.value);setEditor(null)}}>
        <option value="">All categories</option>
        {rows.filter(o=>o.field===dependency&&o.active).map(o=><option key={o.id}>{o.label}</option>)}
      </Select>}
      <Input aria-label="Search options" placeholder="Search options" value={search} onChange={e=>setSearch(e.target.value)}/>
      {write && field!=='machine_category' && <Button type="button" icon={Plus} disabled={!!dependency&&!parent} onClick={()=>setEditor('new')}>Add new</Button>}
    </div>
    {options.error && <p role="alert">{options.error.message}</p>}
    {options.isLoading && <p>Loading options…</p>}
    {editor && write && <OptionEditor key={editor==='new'?'new':editor.id} company={company} field={field}
      parent={editor==='new'?parent:editor.parent} record={editor==='new'?undefined:editor}
      close={()=>setEditor(null)} done={()=>{setEditor(null);setSearch('')}}/>}
    {!filtered.length && options.isSuccess && <p>No matching options.</p>}
    {filtered.map(o=><div className="toolbar" key={o.id} style={{paddingBlock:12,borderBottom:'1px solid var(--border, #ccd5df)'}}>
      <div style={{flex:'1 1 220px',overflowWrap:'anywhere'}}><strong>{o.label}</strong> {o.parent && ' · '+o.parent}
        {field==='machine_type' && <div>{[eligible(rows,o.parent,o.label,false)&&'Production',eligible(rows,o.parent,o.label,true)&&'Conversion'].filter(Boolean).join(' · ')||'Maintenance only'}</div>}
        <div><small>{new Date(o.created_at).toLocaleDateString()} · {o.created_by??'System'}</small></div>
      </div>
      <span>{o.active?'Active':'Inactive'}</span>
      {write&&<Button type="button" size="small" variant="ghost" icon={Pencil} onClick={()=>setEditor(o)}>Edit</Button>}
    </div>)}
  </Card>
}
