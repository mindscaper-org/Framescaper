/* SPDX-License-Identifier: AGPL-3.0-only */

#pragma once

#include "../../common/exact_time.hpp"
#include "media_plan.hpp"
#include "unified_plan_common.hpp"

#include <cstdint>
#include <optional>
#include <string>
#include <string_view>
#include <utility>
#include <vector>

namespace framescaper::media::unified {

struct temporal_authority final {
	std::int64_t sample_start{};
	std::int64_t sample_duration{};
	std::int64_t sample_rate{};
	std::string sequence_id;
	std::pair<std::int64_t, std::int64_t> sequence_rate;
	std::pair<std::int64_t, std::int64_t> output_rate;
	std::int64_t output_count{};
	std::optional<std::uint64_t> sequence_picture_first_frame{};
};

[[nodiscard]] inline temporal_authority temporal(const json::value& root, const admitted_media_plan& plan) {
	const auto& timebase = json::member(root, "timebase");
	const auto& output = json::member(root, "output");
	return {
		safe_integer(json::member(timebase, "sampleStart"), "sample start"),
		safe_integer(json::member(timebase, "sampleDuration"), "sample duration", 1),
		safe_integer(json::member(timebase, "sampleRate"), "sample rate", 1),
		text(json::member(timebase, "sequenceId"), "sequence ID"),
		rate(json::member(timebase, "sequenceRate"), "sequence rate"),
		rate(json::member(output, "frameRate"), "output rate"),
		safe_integer(json::member(output, "frameCount"), "output frame count", 1),
		plan.sequence_picture_first_frame,
	};
}

inline void validate_retime_intent_time(const json::value& intent, const temporal_authority& clock) {
	std::vector<std::string_view> keys{"kind", "version", "sampleStart", "sampleDuration", "sampleRate", "sequenceBinding", "outputRate", "outputFrameCount", "intersections", "limits"};
	if (clock.sequence_picture_first_frame) keys.emplace_back("pictureCadence");
	json::require_exact_keys(intent, keys);
	if (clock.sequence_picture_first_frame) {
		literal(json::member(intent, "pictureCadence"), scape::native_common::sequence_picture_cadence_v1, "retime picture cadence");
	}
	literal(json::member(intent, "kind"), "video-retime-export-intent", "retime intent kind");
	literal(json::member(intent, "version"), 6, "retime intent version");
	const auto& binding = json::member(intent, "sequenceBinding");
	exact(binding, {"id", "rate"});
	if (safe_integer(json::member(intent, "sampleStart"), "intent sample start") != clock.sample_start
		|| safe_integer(json::member(intent, "sampleDuration"), "intent sample duration", 1) != clock.sample_duration
		|| safe_integer(json::member(intent, "sampleRate"), "intent sample rate", 1) != clock.sample_rate
		|| text(json::member(binding, "id"), "intent sequence ID") != clock.sequence_id
		|| rate(json::member(binding, "rate"), "intent sequence rate") != clock.sequence_rate
		|| rate(json::member(intent, "outputRate"), "intent output rate") != clock.output_rate
		|| safe_integer(json::member(intent, "outputFrameCount"), "intent output count", 1) != clock.output_count) {
		throw json::parse_error("A retime intent disagrees with the plan time authority.");
	}
}

} // namespace framescaper::media::unified
