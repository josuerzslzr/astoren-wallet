{{/* Labels shared by every object of this chart. */}}
{{- define "wallet-api.labels" -}}
app.kubernetes.io/name: wallet-api
app.kubernetes.io/instance: {{ .Release.Name }}
app.kubernetes.io/part-of: astoren
app.kubernetes.io/managed-by: {{ .Release.Service }}
{{- end }}

{{- define "wallet-api.selector" -}}
app.kubernetes.io/name: wallet-api
app.kubernetes.io/instance: {{ .Release.Name }}
{{- end }}

{{/* The image reference: a pinned tag is required and "latest" is refused. */}}
{{- define "wallet-api.image" -}}
{{- $tag := required "image.tag is required (the git SHA deploy.sh builds)" .Values.image.tag -}}
{{- if eq $tag "latest" }}{{ fail "image.tag must not be latest" }}{{ end -}}
{{ .Values.image.repository }}:{{ $tag }}
{{- end }}
