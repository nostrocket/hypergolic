import type {ApprovalOrigin} from '../security/approval-service.ts';
import {getNeighborCatalog} from './catalog-native.ts';
import {connectedNeighbor} from './link-service.ts';
import {uploadBlob} from './peer-content.ts';
import {createNeighborUploads} from './upload.ts';

export const neighborUploads=(check:(origin:ApprovalOrigin)=>void)=>
  createNeighborUploads(getNeighborCatalog,connectedNeighbor,uploadBlob,check);
