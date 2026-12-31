import { packPublicTable,unpackPublicTable,createPublicTableDelta,applyPublicTableDelta,auditWaste,auditMobileUsability,captureMobileViewport } from '../types/index.mjs';
import {preparePublicDelivery,choosePublicDelivery} from '../types/public-delivery.mjs';
import type {PublicTableContract} from '../types/public-packet.mjs';
const a:PublicTableContract={classification:'public-static',schemaId:'demo',scopeId:'public',revision:'r1',key:'id',fields:[{name:'id',type:'integer',nullable:false}]};
const b={...a,revision:'r2'},rows=[{id:1}];
void unpackPublicTable({contract:a,packet:packPublicTable({contract:a,rows})});
void createPublicTableDelta({baseContract:a,targetContract:b,baseRows:[],targetRows:rows});
void applyPublicTableDelta;void preparePublicDelivery;void choosePublicDelivery;void auditWaste;void auditMobileUsability;void captureMobileViewport;
