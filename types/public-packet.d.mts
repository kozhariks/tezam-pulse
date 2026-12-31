export type PublicScalar=string|number|boolean|null;
export interface PublicTableField {readonly name:string;readonly type:'string'|'integer'|'number'|'boolean';readonly nullable:boolean}
export interface PublicTableContract {readonly classification:'public-static';readonly schemaId:string;readonly scopeId:string;readonly revision:string;readonly fields:readonly PublicTableField[];readonly key:string}
export type PublicRow=Readonly<Record<string,PublicScalar>>;
export type PublicColumn=Readonly<{kind:'raw';values:readonly PublicScalar[]}|{kind:'dict';values:readonly PublicScalar[];indices:readonly number[]}|{kind:'rle';runs:readonly (readonly [PublicScalar,number])[]}|{kind:'delta-rle';first:number;runs:readonly (readonly [number,number])[]}>;
export interface PublicTablePacket {readonly schema:'pulse-public-table/v1';readonly schemaId:string;readonly scopeId:string;readonly revision:string;readonly fields:readonly string[];readonly count:number;readonly columns:readonly PublicColumn[]}
export interface PublicTableDelta {readonly schema:'pulse-public-delta/v1';readonly schemaId:string;readonly scopeId:string;readonly fromRevision:string;readonly toRevision:string;readonly baseDigest:string;readonly targetDigest:string;readonly targetCount:number;readonly removed:readonly (string|number)[];readonly upserts:PublicTablePacket;readonly order:readonly (string|number)[]|null}
export function normalizePublicTableContract(input:PublicTableContract):PublicTableContract;
export function normalizePublicTable(input:{contract:PublicTableContract;rows:readonly PublicRow[]}):Readonly<{contract:PublicTableContract;rows:readonly PublicRow[]}>;
export function packPublicTable(input:{contract:PublicTableContract;rows:readonly PublicRow[]}):PublicTablePacket;
export function unpackPublicTable(input:{contract:PublicTableContract;packet:unknown}):readonly PublicRow[];
export function hashPublicTable(input:{contract:PublicTableContract;rows:readonly PublicRow[]}):Promise<string>;
export function createPublicTableDelta(input:{baseContract:PublicTableContract;targetContract:PublicTableContract;baseRows:readonly PublicRow[];targetRows:readonly PublicRow[]}):Promise<PublicTableDelta>;
export function applyPublicTableDelta(input:{baseContract:PublicTableContract;targetContract:PublicTableContract;baseRows:readonly PublicRow[];delta:unknown;expectedTargetDigest?:string}):Promise<Readonly<{revision:string;digest:string;rows:readonly PublicRow[]}>>;

export interface PublicSnapshot {readonly contract:PublicTableContract;readonly revision:string;readonly digest:string;readonly rows:readonly PublicRow[]}
export type PublicUpdateResult=Readonly<{applied:true;reason:'UPDATED';snapshot:PublicSnapshot}|{applied:false;reason:string}>;
export function createPublicSnapshotStore(input:{contract:PublicTableContract}):Readonly<{snapshot:()=>PublicSnapshot|null;reset:()=>void;beginUpdate:()=>Readonly<{baseHint:Readonly<{revision:string;digest:string}>|null;acceptFull:(input:{contract:PublicTableContract;rows:readonly PublicRow[];expectedDigest:string})=>Promise<PublicUpdateResult>;acceptDelta:(input:{targetContract:PublicTableContract;delta:unknown;expectedTargetDigest:string})=>Promise<PublicUpdateResult>;abort:()=>void}>}>;
