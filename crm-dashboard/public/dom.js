// Builds elements from plain data. Text is always set as text, so a record can never inject markup.
const SVG_NS = 'http://www.w3.org/2000/svg';
const SVG_TAGS = new Set(['svg', 'path', 'rect', 'line', 'text', 'g', 'title']);

export function h(tag, props, ...children) {
    const isSvg = SVG_TAGS.has(tag);
    const node = isSvg ? document.createElementNS(SVG_NS, tag) : document.createElement(tag);
    Object.entries(props || {}).forEach(([name, value]) => {
        if (value === null || value === undefined || value === false) { return; }
        if (name.startsWith('on')) { node.addEventListener(name.slice(2), value); }
        else if (name === 'style') { Object.entries(value).forEach(([key, item]) => node.style.setProperty(key, item)); }
        else { node.setAttribute(name === 'className' ? 'class' : name, value === true ? '' : value); }
    });
    node.append(...children.flat(Infinity).filter(child => child !== null && child !== undefined && child !== false));
    return node;
}
