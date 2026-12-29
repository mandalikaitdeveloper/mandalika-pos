package handlers

import (
	"errors"
	"net/http"

	"github.com/go-chi/chi/v5"
	"github.com/google/uuid"

	"github.com/mandalika/pos-backend/internal/api"
	"github.com/mandalika/pos-backend/internal/apperr"
	"github.com/mandalika/pos-backend/internal/auth"
	"github.com/mandalika/pos-backend/internal/ota"
)

// The admin's side of tablet updates (admin-only routes). Each change answers with the fresh list.

// ListOtaReleases is GET /ota/releases.
func (h *Handlers) ListOtaReleases(w http.ResponseWriter, r *http.Request) {
	rows, err := h.Repo.OtaReleaseList(r.Context())
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	pilotID, pilotName, err := h.Repo.OtaPilotOutlet(r.Context())
	if err != nil {
		writeErr(w, r, http.StatusInternalServerError, err)
		return
	}
	stages := make([]ota.StageRow, len(rows))
	for i, row := range rows {
		stages[i] = row.Stage()
	}
	statuses := ota.ReleaseStatuses(stages)
	releases := make([]api.OtaRelease, 0, len(rows))
	for i, row := range rows {
		id, err := uuid.Parse(row.ID)
		if err != nil {
			writeErr(w, r, http.StatusInternalServerError, err)
			return
		}
		build := row.TargetCode
		if build == nil {
			build = row.NativeCode
		}
		releases = append(releases, api.OtaRelease{
			Id: id, Version: row.Version, NativeVersionCode: nullableOf(build), Status: api.OtaReleaseStatus(statuses[i]),
			ReleaseType: nullableOf(row.ReleaseType), Size: row.Size, Checksum: row.Checksum, CommitSha: nullableOf(row.CommitSHA),
			CreatedAt: row.CreatedAt, CreatedByName: nullableOf(row.CreatedByName),
			OpenedAt: nullableOf(row.OpenedAt), OpenedByName: nullableOf(row.OpenedByName),
			WithdrawnAt: nullableOf(row.WithdrawnAt), WithdrawnByName: nullableOf(row.WithdrawnByName),
		})
	}
	var bucket *string
	if h.otaBucket != "" {
		bucket = &h.otaBucket
	}
	var outletID *uuid.UUID
	if pilotID != nil {
		id, err := uuid.Parse(*pilotID)
		if err != nil {
			writeErr(w, r, http.StatusInternalServerError, err)
			return
		}
		outletID = &id
	}
	writeJSON(w, http.StatusOK, api.OtaReleaseListResponse{Data: api.OtaReleaseList{
		Bucket: nullableOf(bucket), PilotOutletId: nullableOf(outletID), PilotOutletName: nullableOf(pilotName), Releases: releases,
	}})
}

// OpenOtaRelease is POST /ota/releases/{id}/open.
func (h *Handlers) OpenOtaRelease(w http.ResponseWriter, r *http.Request) {
	uid, _ := r.Context().Value(auth.CtxUserID).(string)
	h.answerOtaChange(w, r, h.Write.OpenOtaRelease(r.Context(), chi.URLParam(r, "id"), uid))
}

// WithdrawOtaRelease is POST /ota/releases/{id}/withdraw.
func (h *Handlers) WithdrawOtaRelease(w http.ResponseWriter, r *http.Request) {
	uid, _ := r.Context().Value(auth.CtxUserID).(string)
	h.answerOtaChange(w, r, h.Write.WithdrawOtaRelease(r.Context(), chi.URLParam(r, "id"), uid))
}

// SetOtaPilotOutlet is PUT /ota/pilot-outlet.
func (h *Handlers) SetOtaPilotOutlet(w http.ResponseWriter, r *http.Request) {
	in, ok := decodeWrite[api.OtaPilotOutletInput](w, r)
	if !ok {
		return
	}
	uid, _ := r.Context().Value(auth.CtxUserID).(string)
	h.answerOtaChange(w, r, h.Write.SetOtaPilotOutlet(r.Context(), in.OutletId.String(), uid))
}

// answerOtaChange answers a release change: the fresh list, or the refusal's own message.
func (h *Handlers) answerOtaChange(w http.ResponseWriter, r *http.Request, err error) {
	if err == nil {
		h.ListOtaReleases(w, r)
		return
	}
	status := http.StatusInternalServerError
	var coded apperr.Coded
	if errors.As(err, &coded) {
		switch coded.ErrorCode() {
		case apperr.NotFound:
			status = http.StatusNotFound
		case apperr.Conflict:
			status = http.StatusConflict
		}
	}
	writeErr(w, r, status, err)
}
