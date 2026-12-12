/* SPDX-License-Identifier: AGPL-3.0-only */

export function createRecordingFixture() {
	const gl = createRecordingContext();
	return {
		gl,
		recording: gl.recording,
		canvas: {
			width: 640,
			height: 360,
			addEventListener() {},
			removeEventListener() {},
			getBoundingClientRect: () => ({ width: 640, height: 360 }),
			getContext: () => gl,
		},
	};
}

function createRecordingContext() {
	let nextId = 0;
	let nextConstant = 100;
	const constants = new Map();
	const constant = (name) => {
		if (!constants.has(name)) constants.set(name, nextConstant += 1);
		return constants.get(name);
	};
	const state = {
		activeTexture: null,
		framebuffer: null,
		program: null,
		textures: new Map(),
		uniforms: new Map(),
	};
	const draws = [];
	const clears = [];
	const allocations = [];
	const blendFactors = [];
	const deletedFramebuffers = [];
	const recording = {
		draws,
		clears,
		allocations,
		blendFactors,
		deletedFramebuffers,
		reset() {
			draws.length = 0;
			clears.length = 0;
			allocations.length = 0;
			blendFactors.length = 0;
			deletedFramebuffers.length = 0;
			state.uniforms.clear();
			state.textures.clear();
		},
	};
	const target = {
		recording,
		getShaderParameter: () => true,
		getProgramParameter: () => true,
		getShaderInfoLog: () => '',
		getProgramInfoLog: () => '',
		getAttribLocation: () => 0,
		getUniformLocation: (program, name) => ({ program, name }),
		createShader: (type) => ({ id: nextId += 1, type, source: '' }),
		shaderSource: (shader, source) => { shader.source = source; },
		createProgram: () => ({ id: nextId += 1, shaders: [] }),
		attachShader: (program, shader) => { program.shaders.push(shader); },
		createBuffer: () => ({ id: nextId += 1 }),
		createTexture: () => ({ id: nextId += 1 }),
		createFramebuffer: () => ({ id: nextId += 1 }),
		deleteFramebuffer: (framebuffer) => { deletedFramebuffers.push(framebuffer); },
		createVertexArray: () => ({ id: nextId += 1 }),
		checkFramebufferStatus: () => constant('FRAMEBUFFER_COMPLETE'),
		useProgram: (program) => { state.program = program; },
		clearColor: (red, green, blue, alpha) => {
			clears.push({ framebuffer: state.framebuffer, color: [red, green, blue, alpha] });
		},
		bindFramebuffer: (_target, framebuffer) => { state.framebuffer = framebuffer; },
		texImage2D: (...args) => { if (args.length === 9) allocations.push([args[3], args[4]]); },
		blendFuncSeparate: (...factors) => { blendFactors.push(factors); },
		activeTexture: (textureUnit) => { state.activeTexture = textureUnit; },
		bindTexture: (_target, texture) => { state.textures.set(state.activeTexture, texture); },
		uniform1i: (location, value) => setUniform(state, location, value),
		uniform1f: (location, value) => setUniform(state, location, value),
		uniform2f: (location, first, second) => setUniform(state, location, [first, second]),
		uniform2fv: (location, value) => setUniform(state, location, Array.from(value)),
		uniform4f: (location, ...value) => setUniform(state, location, value),
		uniform4fv: (location, value) => setUniform(state, location, Array.from(value)),
		uniformMatrix3fv: (location, _transpose, value) => (
			setUniform(state, location, Array.from(value))
		),
		drawArrays: () => {
			draws.push({
				program: state.program,
				framebuffer: state.framebuffer,
				textures: new Map(state.textures),
				uniforms: Object.fromEntries(
					[...state.uniforms]
						.filter(([location]) => location.program === state.program)
						.map(([location, value]) => [location.name, value]),
				),
			});
		},
	};
	return new Proxy(target, {
		get(source, property) {
			if (property in source) return source[property];
			if (typeof property === 'string' && /^[A-Z][A-Z0-9_]*$/u.test(property)) {
				return constant(property);
			}
			const noop = () => undefined;
			source[property] = noop;
			return noop;
		},
	});
}

function setUniform(state, location, value) {
	state.uniforms.set(location, value);
}
