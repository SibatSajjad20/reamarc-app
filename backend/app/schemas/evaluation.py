from typing import Any, Dict, List, Optional

from pydantic import BaseModel, Field


class EvaluationDraftRequest(BaseModel):
    form_type: str = "self"
    cycle_key: Optional[str] = None
    answers: Dict[str, Any] = Field(default_factory=dict)


class EvaluationCommentRequest(BaseModel):
    body: str
    review_score: Optional[float] = None


class EvaluationGenerateRequest(BaseModel):
    cycle_key: Optional[str] = None


class EvaluationTeamLeadConfig(BaseModel):
    lead_user_id: str
    member_ids: List[str] = Field(default_factory=list)


class EvaluationSettingsUpdateRequest(BaseModel):
    team_leads: List[EvaluationTeamLeadConfig] = Field(default_factory=list)
