function extract_model(model_path, output_json_path)
%EXTRACT_MODEL  Extract System Composer model data to JSON for SysML2Chatbot.
%
%   extract_model(MODEL_PATH, OUTPUT_JSON_PATH)
%   extract_model(MODEL_PATH)   % saves <model>_data.json next to the .slx
%
%   Example:
%       extract_model('C:/models/MySystem.slx', 'C:/out/MySystem_data.json')

    if nargin < 1 || isempty(model_path)
        error('extract_model:missingInput', 'Provide the path to the .slx file.');
    end
    if nargin < 2 || isempty(output_json_path)
        [folder, name, ~] = fileparts(model_path);
        output_json_path   = fullfile(folder, [name '_data.json']);
    end

    % Make sure the model folder is on the path
    model_folder = fileparts(model_path);
    if ~isempty(model_folder)
        addpath(model_folder);
    end

    [~, model_name, ~] = fileparts(model_path);
    fprintf('[extract_model] Loading: %s\n', model_name);

    try
        mdl = systemcomposer.loadModel(model_name);
    catch ME
        error('extract_model:loadFailed', ...
              'Could not load model ''%s'': %s', model_path, ME.message);
    end

    % ── top-level data ──────────────────────────────────────────────────────
    data              = struct();
    data.model_name   = mdl.Name;
    data.generated_at = char(datetime('now', 'Format', 'yyyy-MM-dd HH:mm:ss'));

    try; data.description = mdl.Description; catch; data.description = ''; end

    % Profiles / stereotypes in use
    data.profiles = {};
    try
        for i = 1:length(mdl.Profiles)
            data.profiles{end+1} = mdl.Profiles(i).Name;
        end
    catch; end

    % ── root architecture ───────────────────────────────────────────────────
    fprintf('[extract_model] Extracting architecture...\n');
    try
        data.architecture = extract_architecture(mdl.Architecture, mdl.Name, 0);
    catch ME
        warning('extract_model:archFailed', 'Architecture extraction failed: %s', ME.message);
        data.architecture = make_empty_arch(mdl.Name);
    end

    % ── save JSON ───────────────────────────────────────────────────────────
    fprintf('[extract_model] Writing JSON to: %s\n', output_json_path);
    try
        json_str = jsonencode(data, 'PrettyPrint', true);
    catch
        json_str = jsonencode(data);          % older MATLAB without PrettyPrint
    end

    fid = fopen(output_json_path, 'w', 'n', 'UTF-8');
    if fid == -1
        error('extract_model:writeFailed', 'Cannot write to: %s', output_json_path);
    end
    fprintf(fid, '%s', json_str);
    fclose(fid);

    close_system(model_name, 0);
    fprintf('[extract_model] Done.\n');
end

% ============================================================
%  HELPERS
% ============================================================

function arch_data = extract_architecture(arch, arch_name, depth)
    MAX_DEPTH = 10;
    arch_data              = struct();
    arch_data.name         = arch_name;
    arch_data.components   = {};
    arch_data.connections  = {};

    if depth >= MAX_DEPTH; return; end

    % Components
    try
        comps = arch.Components;
        for i = 1:length(comps)
            try
                arch_data.components{end+1} = extract_component(comps(i), depth);
            catch ME
                warning('extract_model:compFailed', 'Component %d failed: %s', i, ME.message);
            end
        end
    catch ME
        warning('extract_model:compsFailed', 'Components query failed: %s', ME.message);
    end

    % Connections
    try
        conns = arch.Connections;
        for i = 1:length(conns)
            try
                arch_data.connections{end+1} = extract_connection(conns(i));
            catch ME
                warning('extract_model:connFailed', 'Connection %d failed: %s', i, ME.message);
            end
        end
    catch ME
        warning('extract_model:connsFailed', 'Connections query failed: %s', ME.message);
    end
end

function comp_data = extract_component(comp, depth)
    comp_data              = struct();
    comp_data.name         = comp.Name;
    comp_data.is_composite = false;

    % Description
    try; comp_data.description = comp.Description; catch; comp_data.description = ''; end

    % Ports
    comp_data.ports = {};
    try
        ports = comp.Ports;
        for i = 1:length(ports)
            try
                p              = ports(i);
                pd             = struct();
                pd.name        = p.Name;
                try;  pd.direction = char(p.Direction); catch; pd.direction = ''; end
                try;  pd.type      = char(p.Type);      catch; pd.type      = ''; end
                comp_data.ports{end+1} = pd;
            catch; end
        end
    catch; end

    % Stereotypes
    comp_data.stereotypes = {};
    try
        for i = 1:length(comp.Stereotypes)
            st = comp.Stereotypes(i);
            comp_data.stereotypes{end+1} = [char(st.Profile) '.' char(st.Name)];
        end
    catch; end

    % Stereotype property values (key metadata)
    comp_data.properties = struct();
    try
        propNames = comp.getStereotypePropertyNames();
        for i = 1:length(propNames)
            pn = propNames{i};
            try
                pv = comp.getStereotypePropertyValue(pn);
                if ischar(pv) || isstring(pv) || isnumeric(pv) || islogical(pv)
                    safe_name = regexprep(pn, '[^a-zA-Z0-9_]', '_');
                    comp_data.properties.(safe_name) = pv;
                end
            catch; end
        end
    catch; end

    % Sub-architecture (composite component)
    comp_data.sub_architecture = make_empty_arch(comp.Name);
    try
        own_arch = comp.OwnedArchitecture;
        if ~isempty(own_arch)
            comp_data.is_composite    = true;
            comp_data.sub_architecture = extract_architecture(own_arch, comp.Name, depth + 1);
        end
    catch; end
end

function conn_data = extract_connection(conn)
    conn_data                   = struct();
    conn_data.name              = '';
    conn_data.source_component  = '';
    conn_data.source_port       = '';
    conn_data.destination_component = '';
    conn_data.destination_port      = '';
    conn_data.label             = '';

    try; conn_data.name = conn.Name; catch; end

    % Source
    try
        src = conn.Source;
        if isa(src, 'systemcomposer.arch.CompPort')
            conn_data.source_component = src.Component.Name;
            conn_data.source_port      = src.Name;
        elseif isa(src, 'systemcomposer.arch.ArchPort')
            conn_data.source_component = '[Boundary]';
            conn_data.source_port      = src.Name;
        end
    catch; end

    % Destination
    try
        dst = conn.Destination;
        if isa(dst, 'systemcomposer.arch.CompPort')
            conn_data.destination_component = dst.Component.Name;
            conn_data.destination_port      = dst.Name;
        elseif isa(dst, 'systemcomposer.arch.ArchPort')
            conn_data.destination_component = '[Boundary]';
            conn_data.destination_port      = dst.Name;
        end
    catch; end

    % Build label
    if ~isempty(conn_data.source_port) && ~isempty(conn_data.destination_port)
        conn_data.label = [conn_data.source_port ' → ' conn_data.destination_port];
    end
end

function s = make_empty_arch(name)
    s              = struct();
    s.name         = name;
    s.components   = {};
    s.connections  = {};
end
