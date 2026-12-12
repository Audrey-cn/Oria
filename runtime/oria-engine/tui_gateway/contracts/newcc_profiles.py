"""Profile-owned main-model reasoning settings for NewCC's model center."""
from typing import Literal

from .profiles_vault_complete_foreign_subagents import ProfilesConfigureApplied
from .registry import METHODS, MethodContract

ReasoningEffort = Literal['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max', 'ultra']
_describe = METHODS['profiles.describe']
_configure = METHODS['profiles.configure']


class NewccProfilesDescribeResult(_describe.result):
    reasoning_effort: ReasoningEffort | None = None


class NewccProfilesConfigureParams(_configure.params):
    reasoning_effort: ReasoningEffort | None = None


class NewccProfilesConfigureApplied(ProfilesConfigureApplied):
    reasoning: bool | None = None


class NewccProfilesConfigureResult(_configure.result):
    applied: NewccProfilesConfigureApplied


METHODS['profiles.describe'] = MethodContract(
    'profiles.describe', _describe.params, NewccProfilesDescribeResult, _describe.doc)
METHODS['profiles.configure'] = MethodContract(
    'profiles.configure', NewccProfilesConfigureParams, NewccProfilesConfigureResult, _configure.doc)
