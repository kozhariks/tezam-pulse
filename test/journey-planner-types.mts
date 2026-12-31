import { generateJourneyPlans, searchJourneyGraph } from '../types/index.mjs';
import type { JourneyGraphNode, JourneyReleasePlan } from '../types/journey-planner.mjs';
const nodes:JourneyGraphNode[]=[{id:'catalog',effect:'read',deferable:true,baselineStage:0,latestStage:1,encodedBytes:100,deps:[]}];
const input={journeyId:'shop',buildId:'build',contractId:'contract',checkpoints:['open','cart'],nodes};
const plan:JourneyReleasePlan=generateJourneyPlans(input).baseline;
void plan;
void searchJourneyGraph({...input,isolation:'test-fixtures-only',cases:[{caseId:'train',profileId:'wifi',split:'train'},{caseId:'hold',profileId:'wifi',split:'holdout'}],check:()=>true,replay:({plan})=>({completed:!!plan.id,errors:0,elapsedMs:3,steps:[{id:'open',startMs:0,readyMs:1},{id:'cart',startMs:1,readyMs:3}],outcome:{ok:true}})});
