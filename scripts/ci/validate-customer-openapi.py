#!/usr/bin/env python3
"""Structural/conformance validation of the tracked OpenAPI contracts.

Every tracked spec receives the same base check: YAML parseability, OpenAPI 3.1
identity, info, path and operation shape, resolvable internal and tracked-sibling
$refs, declared security schemes and typed response content. The frozen
customer-domain spec additionally keeps its exact contract assertions. This is
not a full OpenAPI conformance scanner.
"""
import os
import re
import stat
import sys
from pathlib import Path

import yaml

DEFAULT_SPEC = "docs/customer-domain-api-contract.yaml"
SPECS = sys.argv[1:] or [DEFAULT_SPEC]
ROOT = Path(__file__).resolve().parents[2]
TRACKED = {
    "admin-organizations-api.yaml",
    "customer-domain-api-contract.yaml",
    "payment-periods-api.yaml",
    "demo-requests-api.yaml",
    "password-recovery-api.yaml",
    "profile-photos-api.yaml",
    "member-imports-api.yaml",
}
HTTP_METHODS = {"get", "post", "patch", "put", "delete", "head", "options", "trace"}

failures = []
documents = {}


def check(condition, message):
    if not condition:
        failures.append(message)


def load_document(path):
    path = path.parent.resolve() / path.name
    if path not in documents:
        if path.is_symlink() or not path.is_file():
            raise OSError("expected a regular OpenAPI file")
        flags = os.O_RDONLY | getattr(os, "O_NONBLOCK", 0) | getattr(os, "O_NOFOLLOW", 0)
        with os.fdopen(os.open(path, flags), encoding="utf-8") as stream:
            if not stat.S_ISREG(os.fstat(stream.fileno()).st_mode):
                raise OSError("expected a regular OpenAPI file")
            documents[path] = yaml.safe_load(stream)
    return documents[path]


def pointer(document, ref):
    node = document
    for part in ref[2:].split("/"):
        part = part.replace("~1", "/").replace("~0", "~")
        if not isinstance(node, dict) or part not in node:
            return None
        node = node[part]
    return node


def resolve_ref(ref, document):
    if not isinstance(ref, str):
        return None
    if ref.startswith("#/"):
        return pointer(document, ref)
    if ref.startswith("./"):
        name, separator, fragment = ref[2:].partition("#")
        if name not in TRACKED or separator != "#" or not fragment.startswith("/"):
            return None
        sibling = ROOT / "docs" / name
        if not sibling.is_file():
            return None
        return pointer(load_document(sibling), "#" + fragment)
    return None


def deref(node, document):
    seen = 0
    while isinstance(node, dict) and "$ref" in node and seen < 20:
        node = resolve_ref(node["$ref"], document)
        seen += 1
    return node


def references(document):
    pending = [document]
    visited = set()
    while pending:
        node = pending.pop()
        if not isinstance(node, (dict, list)) or id(node) in visited:
            continue
        visited.add(id(node))
        if isinstance(node, dict):
            if "$ref" in node:
                yield node["$ref"]
            pending.extend(node.values())
        else:
            pending.extend(node)


def validate_base(document, label):
    check(isinstance(document, dict), f"{label}: root is not a mapping")
    if not isinstance(document, dict):
        return 0, 0, 0
    check(
        isinstance(document.get("openapi"), str)
        and document["openapi"].startswith("3.1."),
        f"{label}: openapi must be 3.1.x",
    )
    info = document.get("info")
    check(
        isinstance(info, dict)
        and isinstance(info.get("title"), str)
        and bool(info["title"].strip())
        and isinstance(info.get("version"), str)
        and bool(info["version"].strip()),
        f"{label}: info needs a title and version",
    )
    paths = document.get("paths")
    check(isinstance(paths, dict) and bool(paths), f"{label}: paths is empty")
    if not isinstance(paths, dict):
        return 0, 0, 0
    for path, item in paths.items():
        check(isinstance(path, str) and path.startswith("/"), f"{label}: invalid path {path!r}")
        check(not (isinstance(path, str) and path.startswith("/v1")), f"{label}: /v1 prefix on {path}")

    operations = []
    for path, item in paths.items():
        check(isinstance(item, dict), f"{label} {path}: path item is not a mapping")
        if not isinstance(item, dict):
            continue
        for method, operation in item.items():
            if method in HTTP_METHODS:
                check(isinstance(operation, dict), f"{label} {method.upper()} {path}: operation is not a mapping")
                if isinstance(operation, dict):
                    operations.append((path, method, operation))
    check(bool(operations), f"{label}: no operations found")
    operation_ids = set()
    for path, method, operation in operations:
        tag = f"{label} {method.upper()} {path}"
        responses = operation.get("responses")
        check(isinstance(responses, dict) and bool(responses), f"{tag}: missing responses")
        if isinstance(responses, dict):
            for code, response in responses.items():
                check(isinstance(code, str), f"{tag}: non-string response code {code!r}")
                resolved = deref(response, document)
                if not isinstance(resolved, dict):
                    check(False, f"{tag} {code}: response is not a mapping")
                    continue
                check(
                    isinstance(resolved.get("description"), str)
                    and bool(resolved["description"].strip()),
                    f"{tag} {code}: missing description",
                )
                if "content" in resolved:
                    content = resolved["content"]
                    check(isinstance(content, dict) and bool(content), f"{tag} {code}: empty content")
                    if isinstance(content, dict):
                        for media_type, media in content.items():
                            check(
                                isinstance(media, dict) and "schema" in media,
                                f"{tag} {code} {media_type}: missing schema",
                            )
        for parameter in operation.get("parameters", []) or []:
            resolved = deref(parameter, document)
            check(
                isinstance(resolved, dict)
                and isinstance(resolved.get("name"), str)
                and isinstance(resolved.get("in"), str),
                f"{tag}: incomplete parameter",
            )
        if "requestBody" in operation:
            body = deref(operation["requestBody"], document)
            check(isinstance(body, dict) and isinstance(body.get("content"), dict), f"{tag}: malformed requestBody")
        identifier = operation.get("operationId")
        if identifier is not None:
            check(isinstance(identifier, str) and identifier not in operation_ids, f"{tag}: duplicate or invalid operationId")
            if isinstance(identifier, str):
                operation_ids.add(identifier)

    schemes = document.get("components", {}).get("securitySchemes", {}) if isinstance(document.get("components"), dict) else {}
    for requirement in document.get("security", []) or []:
        if not isinstance(requirement, dict):
            check(False, f"{label}: malformed security requirement")
            continue
        for name in requirement:
            check(name in schemes, f"{label}: undeclared security scheme {name}")

    refs = list(references(document))
    check(bool(refs), f"{label}: no $ref found - validator is not exercising the document")
    for ref in refs:
        check(resolve_ref(ref, document) is not None, f"{label}: unresolved $ref: {ref}")
    return len(operations), len(refs), len(paths)


# --- the frozen customer-domain assertions --------------------------------------
# This block is intentionally customer-specific. The generic checks above cover
# every tracked spec; these exact assertions keep the GYM-39 contract frozen.
doc = None
PATH = DEFAULT_SPEC


def resolve(node):
    while isinstance(node, dict) and "$ref" in node:
        target = doc
        for part in node["$ref"][2:].split("/"):
            target = target[part]
        node = target
    return node


def validate_customer():
    # --- exact path set, no /v1 -------------------------------------------------
    paths = sorted(doc["paths"])
    expected = sorted([
        "/staff", "/members", "/members/{memberId}", "/members/{memberId}/last-reminder", "/members/{memberId}/site", "/members/{memberId}/archive", "/members/{memberId}/return", "/members/register-and-collect",
        "/announcements", "/announcements/count", "/announcements/history", "/announcements/recipients",
        "/announcements/{id}/withdraw", "/announcements/{id}/read", "/announcements/{id}/readers",
        "/membership-plans", "/membership-plans/{planId}",
        "/offers", "/offers/{offerId}", "/offers/{offerId}/state",
        "/memberships", "/memberships/{membershipId}", "/memberships/record",
        "/memberships/coverage-batch", "/memberships/coverage-batch/preview",
        "/memberships/{membershipId}/settlement", "/memberships/{membershipId}/cancel-unpaid",
        "/memberships/{membershipId}/correct-import",
        "/staff-schedule", "/staff-schedule/settings", "/staff-schedule/shifts", "/staff-schedule/shifts/change", "/staff-schedule/copy", "/staff-schedule/history", "/staff-schedule/requests", "/staff-schedule/requests/respond", "/monthly-report", "/monthly-report/list", "/monthly-report/file", "/member-answers/totals", "/member-answers/{memberId}", "/member-answers/{memberId}/{answerId}/resolve", "/dashboard-overview", "/gym-details", "/gym-details/insurance", "/fees", "/fees/{id}", "/fees/totals", "/setup-checklist", "/membership-deadlines", "/membership-deadlines/export", "/membership-deadlines/reminder-queue",
        "/membership-deadlines/{membershipId}/reminder-state", "/history", "/gym-export",
        "/message-texts", "/message-texts/{message}/{language}",
        "/closures", "/closures/preview", "/closures/{id}", "/closures/{id}/extend", "/closures/{id}/undo",
        "/notifications/{id}/read", "/notifications/read-all",
        "/subscription",
        "/members/limit-candidates", "/members/archive-batch", "/members/limit-alert",
        "/members/auto-archive/upcoming", "/members/auto-archive/archived", "/members/{memberId}/auto-archive/keep",
    ])
    check(paths == expected, f"path set mismatch: {paths}")
    check(not any(p.startswith("/v1") for p in paths), "/v1 prefix found")

    # --- every operation: header, cache headers, error coverage -----------------
    ops = 0
    for path, item in doc["paths"].items():
        for method, op in item.items():
            if method == "parameters":
                continue
            ops += 1
            label = f"{method.upper()} {path}"
            headers = {resolve(p)["name"] for p in item.get("parameters", [])}
            check("X-Organization-Id" in headers, f"{label}: missing X-Organization-Id")
            responses = op["responses"]
            for code, response in responses.items():
                cache = (resolve(response).get("headers") or {}).get("Cache-Control")
                check(
                    cache == {"schema": {"type": "string", "const": "private, no-store"}},
                    f"{label} {code}: missing private, no-store header",
                )
                if code == "204":
                    check("content" not in response, f"{label} 204: unexpected content")
                else:
                    check("$ref" in response or "content" in response,
                          f"{label} {code}: no content schema")
            for required in ("400", "401", "403", "500", "503"):
                check(required in responses, f"{label}: missing {required}")
            if method == "post":
                success_code = "200" if path in ("/staff", "/members/{memberId}/site", "/members/{memberId}/archive", "/members/{memberId}/return", "/members/{memberId}/auto-archive/keep", "/members/archive-batch", "/members/limit-alert", "/memberships/coverage-batch", "/memberships/coverage-batch/preview", "/memberships/{membershipId}/cancel-unpaid", "/memberships/{membershipId}/correct-import", "/announcements/{id}/withdraw", "/announcements/{id}/read", "/notifications/{id}/read", "/notifications/read-all", "/closures/preview", "/closures/{id}/extend", "/closures/{id}/undo", "/gym-export", "/monthly-report/file") else "201"
                check(success_code in responses, f"{label}: missing {success_code}")
            if method == "patch" or (method == "get" and "{" in path):
                check("404" in responses, f"{label}: missing 404")
            if method in ("post", "patch", "put", "delete"):
                check("409" in responses, f"{label}: missing 409")
            if method in ("post", "patch", "put"):
                check(op["requestBody"]["required"] is True,
                      f"{label}: requestBody not required")
    check(ops == 85, f"expected 85 operations, found {ops}")

    # --- query allowlists --------------------------------------------------------
    def params(path, method, location="query"):
        return sorted(
            resolve(p)["name"]
            for p in doc["paths"][path][method].get("parameters", [])
            if resolve(p)["in"] == location
        )

    for projected in ("/announcements", "/announcements/count", "/announcements/history", "/members", "/membership-plans", "/offers", "/memberships", "/membership-deadlines", "/closures", "/history", "/message-texts", "/subscription"):
        check("X-Gymtrack-Workspace" in params(projected, "get", "header"),
              f"{projected} list must accept the workspace projection header")

    check(params("/announcements/recipients", "get") == ["ids", "kind"], "recipient count query keys")
    check(params("/announcements/{id}/readers", "get") == ["limit", "offset"], "announcement reader query keys")
    check(params("/history", "get") == ["actorAuthUserId", "afterId", "beforeId", "category", "from", "limit", "member", "siteId", "to"],
          "history query keys")
    check(params("/members", "get") == ["afterId", "archived", "coverage", "include", "insurance", "limit", "offset", "q", "siteId", "status"],
          f"member list query keys: {params('/members', 'get')}")
    check(params("/members/auto-archive/upcoming", "get") == ["after", "limit"],
          "auto archive upcoming query keys")
    check(params("/members/auto-archive/archived", "get") == ["after", "date", "limit"],
          "auto archive archived query keys")
    check(params("/members/{memberId}/auto-archive/keep", "post") == [],
          "auto archive keep accepts no query parameters")
    for auto_path, auto_method in (("/members/auto-archive/upcoming", "get"),
                                   ("/members/auto-archive/archived", "get"),
                                   ("/members/{memberId}/auto-archive/keep", "post")):
        check({"200", "400", "401", "403", "404", "500", "503"}
              <= set(doc["paths"][auto_path][auto_method]["responses"]),
              f"{auto_method.upper()} {auto_path}: incomplete responses")
    check("409" in doc["paths"]["/members/{memberId}/auto-archive/keep"]["post"]["responses"],
          "auto archive keep conflict response")
    check(params("/members/{memberId}", "get") == ["feeAfterId", "include", "insuranceAfterId"], "member query keys")
    check(params("/members/{memberId}/last-reminder", "get") == ["kind"], "last reminder query keys")
    check(params("/membership-plans", "get") == ["include", "isActive", "limit", "memberId", "offset", "q", "siteId"],
          f"plan list query keys: {params('/membership-plans', 'get')}")
    check(params("/offers", "get") == ["limit", "offset", "siteId"], "offer list query keys")
    check(params("/memberships", "get") == ["effectiveStatus", "include", "limit", "memberId", "offset", "siteId", "status"],
          f"membership list query keys: {params('/memberships', 'get')}")
    check(params("/setup-checklist", "patch") == [], "setup checklist update accepts no query parameters")
    setup_update = resolve(doc["paths"]["/setup-checklist"]["patch"]["requestBody"]["content"]["application/json"]["schema"])
    check(set(setup_update["properties"]) == {"action", "step"} and setup_update["additionalProperties"] is False,
          "setup checklist update body is strict")
    setup_response = doc["paths"]["/setup-checklist"]["patch"]["responses"]["200"]["content"]["application/json"]["schema"]
    check(setup_response == {"$ref": "#/components/schemas/SetupChecklistUpdateState"},
          "setup checklist update returns the state without a workspace envelope")
    check(params("/dashboard-overview", "get") == ["entry"], "overview accepts only the login entry mode")
    overview_entry = next(resolve(p) for p in doc["paths"]["/dashboard-overview"]["get"]["parameters"] if resolve(p)["name"] == "entry")
    check(overview_entry["schema"] == {"type": "string", "enum": ["login"]}, "overview entry mode is login only")
    media = doc["paths"]["/dashboard-overview"]["get"]["responses"]["200"]["content"]
    check(set(media) == {"application/x-ndjson"}, "overview streams NDJSON")
    overview = resolve(media["application/x-ndjson"]["x-ndjson-line-schema"])
    check(overview["minProperties"] == overview["maxProperties"] == 1,
          "each overview line carries exactly one section")
    check(set(overview["properties"]) == {"workspace", "route", "setupChecklist", "staffSchedule", "upcoming", "expired", "overdue", "summary"},
          "overview section names")
    check(overview["properties"]["route"]["enum"] == ["start", "admin", "choose", "no-access"],
          "overview entry routes are allowlisted")
    check(overview["properties"]["workspace"] == {"$ref": "#/components/schemas/SelectedWorkspace"},
          "overview workspace frame is the selected-workspace projection")
    check(overview["properties"]["setupChecklist"]["oneOf"] == [
        {"$ref": "#/components/schemas/SetupChecklist"},
        {"type": "null"},
    ], "overview setup checklist is optional and nullable")
    check(not overview.get("required") and all(
        {"type": "null"} in overview["properties"][name]["oneOf"]
        for name in ("setupChecklist", "upcoming", "expired", "overdue", "summary")
    ), "overview sections support omission and null")
    check(params("/membership-deadlines", "get") == ["ends", "late", "limit", "offset", "siteId", "view"],
          "deadline list query keys")
    check(params("/closures", "get") == ["limit", "offset", "siteId"], "closure list query keys")
    check(params("/message-texts", "get") == ["include"], "message text query keys")
    message_include = next(
        resolve(p) for p in doc["paths"]["/message-texts"]["get"]["parameters"]
        if resolve(p)["name"] == "include"
    )
    check(message_include["schema"] == {"type": "string", "enum": ["closure"]},
          "message text include must only opt into closure")
    check(doc["components"]["schemas"]["MessageTexts"]["properties"]["items"]["maxItems"] == 18,
          "message texts bound covers six messages and three languages")
    check(params("/membership-deadlines/export", "get") == ["ends", "late", "siteId", "view"],
          "deadline export query keys")
    check(params("/membership-deadlines/reminder-queue", "get") == ["ends", "late", "siteId", "view"],
          "reminder queue query keys")
    check(params("/membership-deadlines/{membershipId}/reminder-state", "get") == ["owed", "periodId", "siteId", "view"],
          "reminder state query keys")
    export_response = doc["paths"]["/membership-deadlines/export"]["get"]["responses"]["200"]
    check(export_response["content"] == {"text/csv": {"schema": {"type": "string"}}},
          "deadline export must return CSV")
    check("Content-Disposition" in export_response["headers"], "deadline export attachment header")
    gym_export = doc["paths"]["/gym-export"]["post"]
    gym_export_response = gym_export["responses"]["200"]
    check(gym_export_response["content"] == {"application/zip": {"schema": {"type": "string", "format": "binary"}}},
          "gym export must return a ZIP")
    check("Content-Disposition" in gym_export_response["headers"], "gym export attachment header")
    check("413" in gym_export["responses"], "gym export must declare its size limit")
    gym_export_body = gym_export["requestBody"]["content"]["application/json"]["schema"]
    check(gym_export_body["required"] == ["password"] and gym_export_body["additionalProperties"] is False,
          "gym export accepts only the password")
    membership_params = doc["paths"]["/memberships"]["get"]["parameters"]
    include = next(resolve(item) for item in membership_params if resolve(item)["name"] == "include")
    check(include["schema"] == {"type": "string", "enum": ["relations"]},
          "membership include must be an explicit relations opt-in")
    relations = doc["components"]["schemas"]["MembershipWithRelations"]
    check("member" in relations["required"] and "plan" in relations["required"],
          "expanded memberships require both relation summaries")
    check("member" not in doc["components"]["schemas"]["Membership"]["properties"],
          "default membership contract must remain unchanged")
    schemas = doc["components"]["schemas"]
    check("validity" in schemas["MembershipRead"]["required"], "membership reads require validity")
    check("validity" in schemas["MembershipWithRelations"]["required"], "expanded membership reads require validity")
    check(schemas["EffectiveMembershipStatus"]["enum"] == ["scheduled", "active", "expired", "cancelled", "suspended"],
          "effective statuses must distinguish upcoming from stored status and exclude payment states")
    check("validity" not in schemas["Membership"]["properties"], "mutation response must retain stored status only")
    for mutation in ("CreateMembership", "PatchMembership"):
        check("validity" not in schemas[mutation]["properties"], f"{mutation} cannot accept derived validity")

    member, with_reminders = schemas["Member"], schemas["MemberWithReminders"]
    check("reminders" not in member["properties"], "default member contract must remain unchanged")
    check(with_reminders["required"] == [*member["required"], "reminders"]
          and {**member["properties"], "reminders": with_reminders["properties"]["reminders"]} == with_reminders["properties"],
          "a member with reminders is the member plus reminders")
    check(set(schemas["Reminder"]["properties"]) == {"id", "kind", "language", "subjectDate", "sentAt", "sentByName"},
          "a reminder never carries a phone, a text, a user ID, an email or a site")

    check(set(schemas["MessageText"]["properties"]) == {"message", "language", "body", "closing"},
          "a message text names only its message, language and parts")
    check(set(schemas["GymHistoryEntry"]["properties"]["messageText"]["properties"]) == {"message", "language"},
          "the gym history never carries a message text")

    duplicate = schemas["PossibleDuplicate"]
    check(set(duplicate["properties"]) - set(duplicate["required"]) == {"membershipEndDate"},
          "a possible duplicate makes only the membership end date optional")
    check(not {"phone", "email", "status", "plan", "paymentState", "amountMinor"} & set(duplicate["properties"]),
          "a possible duplicate never carries contact, plan or payment data")
    for path in ("/members", "/members/register-and-collect"):
        check({"200", "201"} <= set(doc["paths"][path]["post"]["responses"]),
              f"POST {path}: needs the duplicate warning and the created answer")

    # --- defaults and bounds ----------------------------------------------------
    p = doc["components"]["parameters"]
    check(p["Limit"]["schema"] == {"type": "integer", "minimum": 1, "maximum": 100, "default": 25},
          "limit default/bounds")
    check(p["Offset"]["schema"] == {"type": "integer", "minimum": 0, "maximum": 100000, "default": 0},
          "offset default/bounds")
    check(p["Organization"]["required"] is True, "organization header not required")
    check(p["MemberSearch"]["name"] == "q" and p["PlanSearch"]["name"] == "q",
          "search parameters must be named q")
    check(doc["components"]["schemas"]["SearchTerm"]["maxLength"] == 100,
          "search term maxLength must be 100")
    check(doc["security"] == [{"SupabaseBearer": []}], "security scheme")

    # --- envelope: hasMore, never total -----------------------------------------
    for name, item in doc["components"]["schemas"].items():
        if name.endswith("Page"):
            required = ["items", "hasMore"] if name == "MembershipDeadlinePage" else ["items", "limit", "offset", "hasMore"]
            check(item.get("required") == required,
                  f"{name} required = {item.get('required')}")
            check("hasMore" in item["properties"], f"{name} missing hasMore")
            check("total" not in item["properties"], f"{name} still has total")
            check(item.get("additionalProperties") is False, f"{name} allows extra keys")
    check(doc["components"]["schemas"]["HasMore"].get("type") == "boolean",
          "HasMore must be a boolean")
    for name in ("MemberPage", "MemberSearchPage"):
        auto_archive = doc["components"]["schemas"][name]["properties"].get("autoArchive", {})
        check(auto_archive.get("type") == "boolean" and auto_archive.get("const") is True,
              f"{name} autoArchive marker")
        check("autoArchive" not in doc["components"]["schemas"][name].get("required", []),
              f"{name} autoArchive must stay optional")

    # --- UUID schema matches runtime --------------------------------------------
    compiled = re.compile(doc["components"]["schemas"]["Uuid"]["pattern"])
    samples = {
        "aaaaaaaa-aaaa-1aaa-8aaa-aaaaaaaaaaaa": True,
        "aaaaaaaa-aaaa-8aaa-baaa-aaaaaaaaaaaa": True,
        "3F2504E0-4F89-41D3-9A0C-0305E82C3301": True,
        "aaaaaaaa-aaaa-0aaa-8aaa-aaaaaaaaaaaa": False,
        "aaaaaaaa-aaaa-9aaa-8aaa-aaaaaaaaaaaa": False,
        "aaaaaaaa-aaaa-4aaa-7aaa-aaaaaaaaaaaa": False,
        "aaaaaaaa-aaaa-4aaa-caaa-aaaaaaaaaaaa": False,
        "00000000000040008000000000000000": False,
        " aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa": False,
    }
    for value, want in samples.items():
        check((compiled.fullmatch(value) is not None) == want,
              f"UUID pattern disagrees with expectation on {value!r}")

    # --- planId survives where it is valid --------------------------------------
    for name in ("Membership", "CreateMembership", "PatchMembership"):
        check("planId" in doc["components"]["schemas"][name]["properties"],
              f"{name} lost planId")

    # --- error envelope ----------------------------------------------------------
    err = doc["components"]["schemas"]["Error"]
    check(err["required"] == ["statusCode", "error", "code", "message"], "error envelope shape")
    check(err["properties"]["statusCode"]["enum"] == [400, 401, 403, 404, 409, 500, 503],
          "error status codes")
    return ops


for spec in SPECS:
    path = Path(spec)
    if path.name not in TRACKED:
        failures.append(f"untracked spec: {spec}")
        continue
    label = path.name
    try:
        document = load_document(path)
        ops, refs, paths = validate_base(document, label)
    except (OSError, UnicodeError, yaml.YAMLError) as error:
        failures.append(f"{label}: could not read OpenAPI document ({type(error).__name__})")
        continue
    if path.name == "customer-domain-api-contract.yaml":
        doc = document
        customer_ops = validate_customer()
        print(f"parsed {spec}: {customer_ops} operations, {refs} refs, {paths} paths")
    else:
        print(f"base-validated {spec}: {ops} operations, {refs} refs, {paths} paths")

if failures:
    print(f"\n{len(failures)} FAILURES:")
    for failure in failures:
        print(f"  - {failure}")
    sys.exit(1)
print("OpenAPI validation PASSED")
