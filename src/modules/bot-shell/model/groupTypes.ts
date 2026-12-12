import type {
  PublicOriaCoreGroupContext,
  PublicOriaCoreGroupEvent,
  PublicOriaCoreGroupJsonObject,
  PublicOriaCoreGroupMember,
  PublicOriaCoreGroupMemberInput,
  PublicOriaCoreGroupRoom,
  PublicOriaCoreGroupStateResult,
  PublicOriaCoreGroupTaskInput,
} from '../../../types/electron-api-oria-core';

export type BotGroupRoom = PublicOriaCoreGroupRoom;
export type BotGroupState = PublicOriaCoreGroupStateResult;
export type BotGroupEvent = PublicOriaCoreGroupEvent;
export type BotGroupMember = PublicOriaCoreGroupMember;
export type BotGroupMemberInput = PublicOriaCoreGroupMemberInput;
export type BotGroupContext = PublicOriaCoreGroupContext;
export type BotGroupTask = PublicOriaCoreGroupTaskInput;
export type BotGroupPendingAction = PublicOriaCoreGroupJsonObject;

export interface BotGroupCreateInput {
  name: string;
  members: BotGroupMemberInput[];
  routing?: 'lead' | 'everyone';
  lead_member_id?: string;
  purpose?: string;
}
