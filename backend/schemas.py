"""Pydantic schemas strictly synced with docs/ARCHITECTURE.md API contract."""

from __future__ import annotations

import re
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

NormalStatus = Literal["normal", "abnormal"]
CleanStatus = Literal["clean", "dirty"]
AlarmStatus = Literal["none", "yes"]
UserRole = Literal["admin", "inspector"]
ResolutionStatus = Literal["none", "pending", "resolved"]

DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")
TIME_RE = re.compile(r"^\d{2}:\d{2}$")
USERNAME_RE = re.compile(r"^[a-zA-Z0-9_.-]{3,32}$")


class LoginRequest(BaseModel):
    username: str = Field(..., min_length=1, max_length=64)
    password: str = Field(..., min_length=1, max_length=128)
    remember_me: bool = False


class PasswordChangeRequest(BaseModel):
    current_password: str = Field(..., min_length=1, max_length=128)
    new_password: str = Field(..., min_length=6, max_length=128)


class UserOut(BaseModel):
    id: int
    username: str
    display_name: str
    role: UserRole
    is_active: bool
    must_change_password: bool
    created_at: str
    updated_at: str


class UserCreateRequest(BaseModel):
    username: str = Field(..., min_length=3, max_length=32)
    display_name: str = Field(..., min_length=1, max_length=32)
    password: str = Field(..., min_length=6, max_length=128)
    role: UserRole = "inspector"

    @field_validator("username")
    @classmethod
    def validate_username(cls, v: str) -> str:
        v = v.strip()
        if not USERNAME_RE.match(v):
            raise ValueError("账号仅支持 3-32 位字母、数字、下划线、点或连字符")
        return v

    @field_validator("display_name")
    @classmethod
    def validate_display_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("姓名不能为空")
        return v


class UserUpdateRequest(BaseModel):
    display_name: str | None = Field(default=None, min_length=1, max_length=32)
    role: UserRole | None = None
    is_active: bool | None = None

    @field_validator("display_name")
    @classmethod
    def strip_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v:
            raise ValueError("姓名不能为空")
        return v


class UserResetPasswordRequest(BaseModel):
    new_password: str = Field(..., min_length=6, max_length=128)


class RoomOut(BaseModel):
    id: int
    name: str
    location: str
    sort_order: int
    is_active: bool
    log_count: int = 0
    created_at: str
    updated_at: str


class RoomCreateRequest(BaseModel):
    name: str = Field(..., min_length=1, max_length=64)
    location: str = Field(default="", max_length=128)
    sort_order: int = Field(default=0, ge=-9999, le=9999)

    @field_validator("name")
    @classmethod
    def validate_room_name(cls, v: str) -> str:
        v = v.strip()
        if not v:
            raise ValueError("机房名称不能为空")
        return v

    @field_validator("location")
    @classmethod
    def strip_location(cls, v: str) -> str:
        return v.strip()


class RoomUpdateRequest(BaseModel):
    name: str | None = Field(default=None, min_length=1, max_length=64)
    location: str | None = Field(default=None, max_length=128)
    sort_order: int | None = Field(default=None, ge=-9999, le=9999)
    is_active: bool | None = None

    @field_validator("name")
    @classmethod
    def validate_room_name(cls, v: str | None) -> str | None:
        if v is None:
            return None
        v = v.strip()
        if not v:
            raise ValueError("机房名称不能为空")
        return v

    @field_validator("location")
    @classmethod
    def strip_location(cls, v: str | None) -> str | None:
        if v is None:
            return None
        return v.strip()


class LogPayload(BaseModel):
    room_id: int | None = Field(default=None, ge=1)
    inspection_date: str = Field(..., description="YYYY-MM-DD")
    inspection_time: str = Field(default="09:00", description="HH:MM")
    shift_label: str = Field(default="日常巡检", max_length=32)
    weather: str = Field(default="", max_length=32)
    outdoor_temp: str = Field(default="", max_length=32)

    # 机房环境
    env_temp: str = Field(default="", max_length=32)
    env_humidity: str = Field(default="", max_length=32)
    env_state_note: str = Field(default="", max_length=200)
    env_clean: CleanStatus = "clean"
    env_clean_note: str = Field(default="", max_length=200)
    env_alarm: AlarmStatus = "none"
    env_alarm_note: str = Field(default="", max_length=200)

    power_voltage: str = Field(default="", max_length=32)
    power_current: str = Field(default="", max_length=32)
    power_meter: str = Field(default="", max_length=32)
    power_note: str = Field(default="", max_length=200)

    # 保障设备运行情况
    ac_status: NormalStatus = "normal"
    ac_note: str = Field(default="", max_length=200)
    ups_status: NormalStatus = "normal"
    ups_note: str = Field(default="", max_length=200)
    fire_status: NormalStatus = "normal"
    fire_note: str = Field(default="", max_length=200)
    pdu_status: NormalStatus = "normal"
    pdu_note: str = Field(default="", max_length=200)
    monitor_status: NormalStatus = "normal"
    monitor_note: str = Field(default="", max_length=200)

    # 服务器运行情况
    server_status: NormalStatus = "normal"
    server_status_note: str = Field(default="", max_length=200)
    server_clean: CleanStatus = "clean"
    server_clean_note: str = Field(default="", max_length=200)
    server_alarm: AlarmStatus = "none"
    server_alarm_note: str = Field(default="", max_length=200)

    # 存储设备运行情况
    storage_status: NormalStatus = "normal"
    storage_status_note: str = Field(default="", max_length=200)
    storage_clean: CleanStatus = "clean"
    storage_clean_note: str = Field(default="", max_length=200)
    storage_alarm: AlarmStatus = "none"
    storage_alarm_note: str = Field(default="", max_length=200)

    # 网络与安全系统运行情况
    network_status: NormalStatus = "normal"
    network_status_note: str = Field(default="", max_length=200)
    network_clean: CleanStatus = "clean"
    network_clean_note: str = Field(default="", max_length=200)
    network_alarm: AlarmStatus = "none"
    network_alarm_note: str = Field(default="", max_length=200)

    # 底部事件与值班人
    important_events: str = Field(default="", max_length=5000)
    duty_officer: str | None = Field(default=None, max_length=32)

    @field_validator("inspection_date")
    @classmethod
    def validate_date(cls, v: str) -> str:
        v = v.strip()
        if not DATE_RE.match(v):
            raise ValueError("巡检日期格式需为 YYYY-MM-DD")
        try:
            datetime.strptime(v, "%Y-%m-%d")
        except ValueError as exc:
            raise ValueError("巡检日期不是有效的日历日期") from exc
        return v

    @field_validator("inspection_time")
    @classmethod
    def validate_time(cls, v: str) -> str:
        v = v.strip()
        if not TIME_RE.match(v):
            raise ValueError("巡检时间格式需为 HH:MM")
        hh, mm = int(v[:2]), int(v[3:])
        if not (0 <= hh <= 23 and 0 <= mm <= 59):
            raise ValueError("巡检时间超出有效范围")
        return v

    @field_validator("shift_label")
    @classmethod
    def normalize_shift(cls, v: str) -> str:
        v = v.strip()
        return v or "日常巡检"


class PhotoCaptionUpdate(BaseModel):
    caption: str = Field(default="", max_length=200)


class ResolveLogRequest(BaseModel):
    status: Literal["pending", "resolved"]
    note: str = Field(default="", max_length=1000)


class PhotoPreview(BaseModel):
    id: int
    thumb_url: str
    caption: str


class PhotoOut(BaseModel):
    id: int
    log_id: int
    original_name: str
    mime_type: str
    file_size: int
    width: int
    height: int
    caption: str
    sort_order: int
    file_url: str
    thumb_url: str
    created_at: str


class LogSummaryOut(BaseModel):
    id: int
    room_id: int
    room_name: str
    room_location: str
    inspection_date: str
    inspection_time: str
    shift_label: str
    weekday: str
    weather: str
    outdoor_temp: str
    env_temp: str
    env_humidity: str
    power_meter: str
    important_events: str
    duty_officer: str
    abnormal_count: int
    abnormal_items: list[str]
    resolution_status: ResolutionStatus
    resolution_note: str
    resolved_by: int | None
    resolved_by_name: str | None
    resolved_at: str | None
    photo_count: int
    preview_photos: list[PhotoPreview]
    created_by: int
    author_username: str
    author_name: str
    can_edit: bool
    can_delete: bool
    created_at: str
    updated_at: str


class LogListSummaryOut(BaseModel):
    total_count: int
    abnormal_count: int
    pending_count: int
    photo_count: int
    today_count: int


class LogListOut(BaseModel):
    items: list[LogSummaryOut]
    total: int
    page: int
    page_size: int
    summary: LogListSummaryOut


class LogDetailOut(LogPayload):
    id: int
    room_id: int
    room_name: str
    room_location: str
    weekday: str
    duty_officer: str
    abnormal_count: int
    abnormal_items: list[str]
    resolution_status: ResolutionStatus
    resolution_note: str
    resolved_by: int | None
    resolved_by_name: str | None
    resolved_at: str | None
    created_by: int
    updated_by: int
    author_username: str
    author_name: str
    can_edit: bool
    can_delete: bool
    created_at: str
    updated_at: str
    photos: list[PhotoOut]

